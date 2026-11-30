// ============================================================
//  GLOBALS
// ============================================================
let allData = [];
let congestionData = { huawei: null, nokia: null };
let mergedData = [];
const gneExplorerState = { gnes: [], routes: [], links: [], sites: [], siteCode: '', fileName: '', routeSession: '', routeSessionPromise: null, inventoryVersion: 0, expandedParallelHops: new Set() };
let filteredData = [];
let chartInstance = null;
let congestionChartInstance = null;
let wilayaChartInstance = null;
let wilayaChartSortMode = 'total-desc'; // Track wilaya chart sorting mode
let wilayaChartScaleMode = 'linear'; // Track wilaya chart scale mode: 'logarithmic' or 'linear'
let currentPage = 1;
const pageSize = 24;

// Uploaded source files are kept in this browser only. IndexedDB persists them
// across page closes/restarts; parsing still uses the existing Flask endpoints.
const UPLOAD_DB_NAME = 'mw-link-analyzer-local-files';
const UPLOAD_DB_VERSION = 1;
const UPLOAD_STORE_NAME = 'uploads';
let uploadDbPromise;

function openUploadDb() {
    if (!('indexedDB' in window)) return Promise.reject(new Error('IndexedDB is unavailable in this browser'));
    if (!uploadDbPromise) {
        uploadDbPromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(UPLOAD_DB_NAME, UPLOAD_DB_VERSION);
            request.onupgradeneeded = () => request.result.createObjectStore(UPLOAD_STORE_NAME, { keyPath: 'id' });
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error || new Error('Could not open local file storage'));
        });
    }
    return uploadDbPromise;
}

async function saveUploadedFile(id, file) {
    const db = await openUploadDb();
    await new Promise((resolve, reject) => {
        const tx = db.transaction(UPLOAD_STORE_NAME, 'readwrite');
        tx.objectStore(UPLOAD_STORE_NAME).put({ id, file, name: file.name, type: file.type, lastModified: file.lastModified });
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error || new Error('Could not save the file locally'));
        tx.onabort = () => reject(tx.error || new Error('Local file save was cancelled'));
    });
}

async function getSavedFiles() {
    const db = await openUploadDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(UPLOAD_STORE_NAME, 'readonly');
        const request = tx.objectStore(UPLOAD_STORE_NAME).getAll();
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(request.error || new Error('Could not read locally saved files'));
    });
}

async function clearSavedFiles() {
    const db = await openUploadDb();
    await new Promise((resolve, reject) => {
        const tx = db.transaction(UPLOAD_STORE_NAME, 'readwrite');
        tx.objectStore(UPLOAD_STORE_NAME).clear();
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error || new Error('Could not clear local file storage'));
    });
}

async function persistUploadedFile(id, file) {
    try {
        await saveUploadedFile(id, file);
        const indicator = $('localFilesStatus');
        if (indicator) indicator.textContent = 'Saved in this browser';
    } catch (error) {
        const indicator = $('localFilesStatus');
        if (indicator) indicator.textContent = 'Local save failed';
        showToast('File loaded, but could not be saved in this browser: ' + error.message, 'error');
    }
}

function markFileRestored(persist) {
    if (!persist) {
        const indicator = $('localFilesStatus');
        if (indicator) indicator.textContent = 'Restored from this browser';
    }
}

async function restoreSavedFiles() {
    const overlay = $('startupLoadingOverlay');
    const appShell = document.querySelector('.app');
    const appWasInert = appShell?.inert || false;
    const message = $('startupLoadingMessage');
    const progress = $('startupLoadingProgress');
    try {
        const saved = await getSavedFiles();
        if (!saved.length) return;
        const uploaders = [
            ['mlr', uploadMLR],
            ['huaweiCongestion', uploadCongestion],
            ['nokiaLinks', uploadNokiaLinkTable],
            ['nokiaCongestion', uploadNokiaCongestion],
            ['gne', uploadGneWorkbook],
        ];
        const savedUploads = uploaders.flatMap(([id, uploader]) => {
            const entry = saved.find(item => item.id === id && item.file);
            return entry ? [{ entry, uploader }] : [];
        });
        if (!savedUploads.length) return;

        if (overlay) {
            overlay.classList.remove('hidden');
            appShell.inert = true;
            appShell.setAttribute('aria-busy', 'true');
            overlay.focus();
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }
        if (progress) {
            progress.max = savedUploads.length;
            progress.value = 0;
        }

        let completed = 0;
        const restoreUpload = ({ entry, uploader }) => {
            const restoredFile = new File([entry.file], entry.name, { type: entry.type, lastModified: entry.lastModified });
            return Promise.resolve()
                .then(() => uploader(restoredFile, false))
                .finally(() => {
                    completed += 1;
                    if (progress) progress.value = completed;
                    if (message) message.textContent = `Restoring saved reports (${completed} of ${savedUploads.length})…`;
                });
        };
        const indicator = $('localFilesStatus');
        if (indicator) indicator.textContent = 'Restoring files saved in this browser…';
        if (message) message.textContent = `Restoring ${savedUploads.length} saved report${savedUploads.length === 1 ? '' : 's'}…`;
        await Promise.allSettled(savedUploads.map(restoreUpload));
    } catch (error) {
        const indicator = $('localFilesStatus');
        if (indicator) indicator.textContent = 'Could not restore saved files';
        showToast('Could not restore locally saved files: ' + error.message, 'error');
    } finally {
        if (overlay) overlay.classList.add('hidden');
        if (appShell) {
            appShell.inert = appWasInert;
            appShell.removeAttribute('aria-busy');
        }
    }
}

const freqColorMap = {
    '7':  { bg: '#8f2d2d', label: '7 GHz', cls: 'seven' },
    '15': { bg: '#1a237e', label: '15 GHz', cls: 'dark' },
    '18': { bg: '#2e7d32', label: '18 GHz', cls: 'green' },
    '26': { bg: '#1e88e5', label: '26 GHz', cls: 'sky' },
    '38': { bg: '#9c27b0', label: '38 GHz', cls: 'purple' },
    '42': { bg: '#795548', label: '42 GHz', cls: 'brown' },
    '81': { bg: '#f9a825', label: '80 GHz E-band', cls: 'yellow' },
};
const freqOrder = ['7', '15', '18', '26', '38', '42', '81'];

// ============================================================
//  DOM REFS
// ============================================================
const $ = id => document.getElementById(id);
const currentYearElement = $('currentYear');
if (currentYearElement) currentYearElement.textContent = String(new Date().getFullYear());
const fileInputMLR = $('fileInputMLR');
const fileInputCongestion = $('fileInputCongestion');
const fileInputNokiaLinkTable = $('fileInputNokiaLinkTable');
const fileInputNokiaCongestion = $('fileInputNokiaCongestion');
const fileInputGNE = $('fileInputGNE');
const uploadSection = $('uploadSection');
const toggleUploadsBtn = $('toggleUploadsBtn');
const toggleUploadsLabel = $('toggleUploadsLabel');
const toggleUploadsIcon = $('toggleUploadsIcon');
const uploadZoneMLR = $('uploadZoneMLR');
const uploadZoneCongestion = $('uploadZoneCongestion');
const uploadZoneNokiaLinkTable = $('uploadZoneNokiaLinkTable');
const uploadZoneNokiaCongestion = $('uploadZoneNokiaCongestion');
const uploadZoneGNE = $('uploadZoneGNE');
const statsRow = $('statsRow');
const chartCard = $('chartCard');
const congestionCard = $('congestionCard');
const controlsWrap = $('controlsWrap');
const cardContainer = $('cardContainer');
const searchInput = $('searchInput');
const regionFilter = $('regionFilter');
const regionChartFilter = $('regionChartFilter');
const wilayaMultiselect = $('wilayaMultiselect');
const wilayaDropdownBtn = $('wilayaDropdownBtn');
const wilayaDropdownLabel = $('wilayaDropdownLabel');
const wilayaDropdownMenu = $('wilayaDropdownMenu');
const wilayaSearchInput = $('wilayaSearchInput');
const wilayaSelectAllBtn = $('wilayaSelectAllBtn');
const wilayaClearAllBtn = $('wilayaClearAllBtn');
const wilayaOptionsList = $('wilayaOptionsList');
const wilayaChartMultiselect = $('wilayaChartMultiselect');
const wilayaChartDropdownBtn = $('wilayaChartDropdownBtn');
const wilayaChartDropdownLabel = $('wilayaChartDropdownLabel');
const wilayaChartDropdownMenu = $('wilayaChartDropdownMenu');
const wilayaChartSearchInput = $('wilayaChartSearchInput');
const wilayaChartSelectAllBtn = $('wilayaChartSelectAllBtn');
const wilayaChartClearAllBtn = $('wilayaChartClearAllBtn');
const wilayaChartOptionsList = $('wilayaChartOptionsList');
const wilayaChartResetBtn = $('wilayaChartResetBtn');
let selectedWilayas = new Set();
const wilayaScaleToggleBtn = $('wilayaScaleToggleBtn');
const wilayaScaleIcon = $('wilayaScaleIcon');
const wilayaScaleLabel = $('wilayaScaleLabel');
const congestionMultiselect = $('congestionMultiselect');
const congestionDropdownBtn = $('congestionDropdownBtn');
const congestionDropdownLabel = $('congestionDropdownLabel');
const congestionDropdownMenu = $('congestionDropdownMenu');
const congestionSelectAllBtn = $('congestionSelectAllBtn');
const congestionClearAllBtn = $('congestionClearAllBtn');
const congestionOptionsList = $('congestionOptionsList');
let selectedCongestions = new Set();
const vendorFilter = $('vendorFilter');
const freqMultiselect = $('freqMultiselect');
const freqDropdownBtn = $('freqDropdownBtn');
const freqDropdownLabel = $('freqDropdownLabel');
const freqDropdownMenu = $('freqDropdownMenu');
const freqSelectAllBtn = $('freqSelectAllBtn');
const freqClearAllBtn = $('freqClearAllBtn');
const freqOptionsList = $('freqOptionsList');
let selectedFreqs = new Set();
const typeFilter = $('typeFilter');
const congestionFilter = $('congestionFilter');
const sortSelect = $('sortSelect');
const clearBtn = $('clearBtn');
const exportBtn = $('exportBtn');
const cardGrid = $('cardGrid');
const cardEmpty = $('cardEmpty');
const resultCount = $('resultCount');
const cardViewBtn = $('cardViewBtn');
const tableViewBtn = $('tableViewBtn');
const tableWrap = $('tableWrap');
const linksTableBody = $('linksTableBody');
let currentView = 'cards';
const toast = $('toast');
const toastStack = $('toastStack');
const systemStatusEl = $('systemStatus');
const statusDot = $('statusDot');
const statusText = $('statusText');
const themeIcon = $('themeIcon');
const paginationDiv = $('pagination');
const congNA = $('congNA');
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
const overviewSection = $('overviewSection');
const overviewTab = $('overviewTab');
const analysisTab = $('analysisTab');
const gneTab = $('gneTab');
const backhaulTab = $('backhaulTab');
const uploadsTab = $('uploadsTab');
const analysisView = $('analysisView');
const gneExplorer = $('gneExplorer');
const overviewEmpty = $('overviewEmpty');
const overviewMetrics = $('overviewMetrics');
const linksEmpty = $('linksEmpty');
if (overviewSection && overviewEmpty) overviewSection.append(overviewEmpty);
if (overviewSection && overviewMetrics) overviewSection.append(overviewMetrics);
const gneFileInput = $('gneFileInput');
const gneUploadBtn = $('gneUploadBtn');
const gneSiteSearch = $('gneSiteSearch');
const gneSiteSelect = $('gneSiteSelect');
const gneSearch = $('gneSearch');
const gneSelect = $('gneSelect');
const gneMap = $('gneMap');
const gneRouteList = $('gneRouteList');
const gneDetailCard = $('gneDetailCard');
const gneLinkDetail = $('gneLinkDetail');
const gneSiteOptions = $('gneSiteOptions');
const gneSiteFacetFields = [
    ['regions', 'gneSiteRegion', 'All regions'],
    ['wilayas', 'gneSiteWilaya', 'All wilayas'],
    ['vendors', 'gneSiteVendor', 'All vendors'],
    ['frequencies', 'gneSiteFrequency', 'All frequencies'],
    ['types', 'gneSiteType', 'All types'],
    ['protections', 'gneSiteProtection', 'All protection'],
];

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
const loadingToasts = new Map();

function showToast(msg, type='info') {
    toast.textContent = msg;
    toast.className = 'toast ' + type + ' show';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 3800);
}

function showLoadingToast(msg, key) {
    const loadingKey = key || `loading-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const existing = loadingToasts.get(loadingKey);
    if (existing) {
        existing.textContent = msg;
        existing.classList.add('show');
        return;
    }

    const loadingToast = document.createElement('div');
    loadingToast.className = 'toast loading show';
    loadingToast.textContent = msg;
    toastStack.appendChild(loadingToast);
    loadingToasts.set(loadingKey, loadingToast);
}

function hideLoadingToast(key) {
    const loadingKey = key || null;
    if (!loadingKey) return;
    const loadingToast = loadingToasts.get(loadingKey);
    if (!loadingToast) return;
    loadingToast.remove();
    loadingToasts.delete(loadingKey);
}

// ============================================================
//  SYSTEM STATUS  (front-page readiness chip)
// ============================================================
const STATUS_DOT_STATES = ['is-idle', 'is-loading', 'is-partial', 'is-ready', 'is-error'];
let pendingUploads = 0;
let statusError = null;
let statusErrorTimer = null;

function getAnalysisState() {
    return {
        links: allData.length,
        huaweiLinks: allData.filter(link => (link.vendor || 'Huawei') !== 'Nokia').length,
        nokiaLinks: allData.filter(link => link.vendor === 'Nokia').length,
        congestion: Object.values(congestionData).filter(Boolean).flatMap(data => data.links || []).length,
    };
}

function describeAnalysisState(state) {
    const vendors = [
        state.huaweiLinks ? state.huaweiLinks + ' Huawei' : '',
        state.nokiaLinks ? state.nokiaLinks + ' Nokia' : ''
    ].filter(Boolean).join(' + ');
    if (!state.links && !state.congestion) {
        return { state: 'idle', text: 'Awaiting reports', detail: 'No reports loaded yet — upload an MLR CSV (or Nokia Link Table) and a congestion report to start the analysis.' };
    }
    if (state.links && state.congestion) {
        return { state: 'ready', text: 'Ready for analysis', detail: 'Ready — ' + state.links + ' links (' + vendors + ') matched against ' + state.congestion + ' congestion records. Click to jump to the results.' };
    }
    if (state.links) {
        return { state: 'partial', text: 'Links loaded — add congestion (' + state.links + ')', detail: state.links + ' links loaded (' + vendors + ') with no congestion report yet. Click to open the upload zones.' };
    }
    return { state: 'partial', text: 'Congestion loaded — add links (' + state.congestion + ')', detail: state.congestion + ' congestion records loaded. Add an MLR CSV or a Nokia Link Table to finish the analysis.' };
}

function renderSystemStatus(state, text, detail) {
    if (!systemStatusEl || !statusDot || !statusText) return;
    statusDot.classList.remove(...STATUS_DOT_STATES);
    statusDot.classList.add('is-' + state);
    statusText.textContent = text;
    systemStatusEl.dataset.state = state;
    systemStatusEl.title = detail || text;
    systemStatusEl.setAttribute('aria-label', (text + '. ' + (detail || '')).trim());
}

function updateSystemStatus() {
    if (!systemStatusEl) return;
    if (pendingUploads > 0) {
        renderSystemStatus('loading', 'Loading report…', 'A report is being parsed — the readiness indicator updates automatically.');
        return;
    }
    if (statusError) {
        renderSystemStatus('error', statusError, statusError + ' — click to review the upload zones and try again.');
        return;
    }
    const info = describeAnalysisState(getAnalysisState());
    renderSystemStatus(info.state, info.text, info.detail);
}

function beginUploadStatus(label) {
    pendingUploads += 1;
    renderSystemStatus('loading', 'Loading ' + label + '…', 'Reading ' + label + ' — the readiness indicator updates automatically.');
}

function finishUploadStatus() {
    pendingUploads = Math.max(0, pendingUploads - 1);
    if (pendingUploads === 0) updateSystemStatus();
}

function failUploadStatus(message) {
    statusError = message;
    clearTimeout(statusErrorTimer);
    statusErrorTimer = setTimeout(() => { statusError = null; updateSystemStatus(); }, 6000);
    updateSystemStatus();
}

function clearUploadStatusError() {
    statusError = null;
    clearTimeout(statusErrorTimer);
}

function handleSystemStatusActivate() {
    const state = getAnalysisState();
    const info = describeAnalysisState(state);
    const isReady = state.links > 0 && state.congestion > 0;
    showToast(info.detail, statusError ? 'error' : (isReady ? 'success' : 'info'));
    switchAnalyzerView(isReady ? 'analysis' : 'uploads');
    if (isReady && searchInput) requestAnimationFrame(() => searchInput.focus());
}

// ============================================================
//  UPLOAD LOADING OVERLAY
// ============================================================
let uploadLoadingCount = 0;
function showUploadLoading(message) {
    uploadLoadingCount += 1;
    const overlay = $('uploadLoadingOverlay');
    const text = $('uploadLoadingMessage');
    if (text && message) text.textContent = message;
    if (overlay) overlay.classList.remove('hidden');
}
function hideUploadLoading() {
    uploadLoadingCount = Math.max(0, uploadLoadingCount - 1);
    if (uploadLoadingCount === 0) {
        const overlay = $('uploadLoadingOverlay');
        if (overlay) overlay.classList.add('hidden');
    }
}

// ============================================================
// ============================================================
//  UPLOAD
// ============================================================
function uploadMLR(file, persist = true) {
    const loadingKey = `mlr-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    showLoadingToast('Please wait — Loading MLR file...', loadingKey);
    beginUploadStatus('the MLR CSV');
    if (persist) showUploadLoading('Uploading MLR CSV report…');
    const formData = new FormData();
    formData.append('file', file);
    return fetch('/upload', { method: 'POST', body: formData })
        .then(r => r.json())
        .then(data => {
            if (data.error) {
                showToast('MLR upload error: '+data.error, 'error');
                failUploadStatus('MLR upload failed');
                return;
            }
            allData = allData.filter(link => link.vendor === 'Nokia')
                .concat(data.map(link => ({ ...link, vendor: link.vendor || 'Huawei' })));
            invalidateRouteSession();
            if (persist) persistUploadedFile('mlr', file);
            else markFileRestored(persist);
            refreshGneSiteOptions();
            mergeAndRender();
            showToast('Loaded '+data.length+' links from MLR CSV', 'success');
            $('mlrUploadLabel').textContent = 'MLR loaded — ' + data.length + ' links';
        })
        .catch(e => {
            showToast('MLR upload failed: '+e, 'error');
            failUploadStatus('MLR upload failed');
        })
        .finally(() => { hideLoadingToast(loadingKey); finishUploadStatus(); if (persist) hideUploadLoading(); });
}

function uploadCongestion(file, persist = true) {
    const loadingKey = `huawei-congestion-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    showLoadingToast('Please wait — Loading Huawei congestion file...', loadingKey);
    beginUploadStatus('the Huawei congestion file');
    if (persist) showUploadLoading('Uploading Huawei congestion report…');
    const formData = new FormData();
    formData.append('file', file);
    return fetch('/upload_congestion', { method: 'POST', body: formData })
        .then(r => r.json())
        .then(data => {
            if (data.error) {
                showToast('Congestion upload error: '+data.error, 'error');
                failUploadStatus('Congestion upload failed');
                return;
            }
            congestionData.huawei = { ...data, links: data.links.map(link => ({ ...link, vendor: 'Huawei' })) };
            if (persist) persistUploadedFile('huaweiCongestion', file);
            else markFileRestored(persist);
            mergeAndRender();
            showToast('Loaded congestion data for '+data.links.length+' links', 'success');
            $('congestionUploadLabel').textContent = 'Congestion loaded — ' + data.links.length + ' links';
        })
        .catch(e => {
            showToast('Congestion upload failed: '+e, 'error');
            failUploadStatus('Congestion upload failed');
        })
        .finally(() => { hideLoadingToast(loadingKey); finishUploadStatus(); if (persist) hideUploadLoading(); });
}

function uploadNokiaLinkTable(file, persist = true) {
    const loadingKey = `nokia-link-table-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    showLoadingToast('Please wait — Loading Nokia Link Table...', loadingKey);
    beginUploadStatus('the Nokia Link Table');
    if (persist) showUploadLoading('Uploading Nokia Link Table…');
    const formData = new FormData();
    formData.append('file', file);
    return fetch('/upload_nokia_link_table', { method: 'POST', body: formData })
        .then(r => r.json())
        .then(data => {
            if (data.error) {
                showToast('Nokia Link Table error: ' + data.error, 'error');
                failUploadStatus('Nokia Link Table upload failed');
                return;
            }
            allData = allData.filter(link => link.vendor !== 'Nokia').concat(data);
            invalidateRouteSession();
            if (persist) persistUploadedFile('nokiaLinks', file);
            else markFileRestored(persist);
            refreshGneSiteOptions();
            mergeAndRender();
            showToast('Loaded ' + data.length + ' Nokia links', 'success');
            $('nokiaLinkTableUploadLabel').textContent = 'Nokia Link Table loaded — ' + data.length + ' links';
        })
        .catch(e => {
            showToast('Nokia Link Table upload failed: ' + e, 'error');
            failUploadStatus('Nokia Link Table upload failed');
        })
        .finally(() => { hideLoadingToast(loadingKey); finishUploadStatus(); if (persist) hideUploadLoading(); });
}

function uploadNokiaCongestion(file, persist = true) {
    const loadingKey = `nokia-congestion-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    showLoadingToast('Please wait — Loading Nokia congestion file...', loadingKey);
    beginUploadStatus('the Nokia congestion file');
    if (persist) showUploadLoading('Uploading Nokia congestion report…');
    const formData = new FormData();
    formData.append('file', file);
    return fetch('/upload_nokia_congestion', { method: 'POST', body: formData })
        .then(r => r.json())
        .then(data => {
            if (data.error) {
                showToast('Nokia congestion error: ' + data.error, 'error');
                failUploadStatus('Nokia congestion upload failed');
                return;
            }
            congestionData.nokia = data;
            if (persist) persistUploadedFile('nokiaCongestion', file);
            else markFileRestored(persist);
            mergeAndRender();
            showToast('Loaded Nokia congestion data for ' + data.links.length + ' links', 'success');
            $('nokiaCongestionUploadLabel').textContent = 'Nokia congestion loaded — ' + data.links.length + ' links';
        })
        .catch(e => {
            showToast('Nokia congestion upload failed: ' + e, 'error');
            failUploadStatus('Nokia congestion upload failed');
        })
        .finally(() => { hideLoadingToast(loadingKey); finishUploadStatus(); if (persist) hideUploadLoading(); });
}

// ============================================================
//  MERGE & RENDER
// ============================================================
function mergeAndRender() {
    invalidateRouteSession();
    clearUploadStatusError();
    const congestionLinks = Object.values(congestionData).filter(Boolean).flatMap(data => data.links || []);
    if (!allData.length) {
        $('uploadRequired').textContent = 'Select a link inventory to start the analysis.';
        updateSystemStatus();
        return;
    }

    const congMap = {};
    congestionLinks.forEach(c => {
        const key = `${c.vendor || 'Huawei'}:${String(c.linkName || '').trim().replace(/\s+/g, '').toLowerCase()}`;
        if (key && !congMap[key]) congMap[key] = c;
    });
    const normalizeMatchText = value => String(value || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '');
    const findCongestionMatches = link => {
        const linkName = String(link.linkName || '').trim();
        const exact = congMap[`${link.vendor || 'Huawei'}:${linkName.replace(/\s+/g, '').toLowerCase()}`];
        if (exact) return [exact];
        if (linkName.length >= 5) return [];

        const sourceNE = normalizeMatchText(link.srcNE);
        const sinkNE = normalizeMatchText(link.sinkNE);
        if (!sourceNE || !sinkNE) return [];
        return congestionLinks.filter(congestionLink => {
            if ((congestionLink.vendor || 'Huawei') !== (link.vendor || 'Huawei')) return false;
            const congestionName = normalizeMatchText(congestionLink.linkName);
            const forwardMatch = congestionName.includes(sourceNE) && congestionName.includes(sinkNE);
            return forwardMatch;
        });
    };
    const seenLinks = new Set();
    mergedData = allData.reduce((uniqueLinks, link) => {
        const key = `${link.vendor || 'Huawei'}:${String(link.linkName || '').trim().replace(/\s+/g, '').toLowerCase()}`;
        if (!key || seenLinks.has(key)) return uniqueLinks;
        seenLinks.add(key);
        const congestionMatches = findCongestionMatches(link);
        let congestion = congestionMatches[0] || null;
        if (!congestion && congestionLinks.length) {
            congestion = {
                vendor: link.vendor || 'Huawei',
                linkName: link.linkName,
                wilaya: link.wilaya || '—',
                bwUtil: 0,
                bwKbps: 0,
                throughputMbps: 0,
                drop: 0,
                rang: '[00%-70%]',
                isDefault: true
            };
        } else if (congestion && (!congestion.wilaya || congestion.wilaya === '—')) {
            congestion.wilaya = link.wilaya || congestion.wilaya || '—';
        }
        const protection = link.protection || (link.nokiaConfig || `${1 + (link.variants ? link.variants.length : 0)}+0`);
        uniqueLinks.push({
            ...link,
            protection,
            wilaya: link.wilaya || (congestion ? congestion.wilaya : '—'),
            congestion,
            congestionVariants: congestionMatches.length > 0
                ? (Array.isArray(congestion.variants) ? congestion.variants : [])
                    .concat(congestionMatches.slice(1))
                : []
        });
        return uniqueLinks;
    }, []);
    $('uploadRequired').textContent = congestionLinks.length
        ? 'Both files loaded. Analysis ready.'
        : 'Link inventory loaded. Add a congestion report for capacity analysis.';
    updateSystemStatus();
    renderAll();
}

function invalidateRouteSession() {
    gneExplorerState.routeSession = '';
    gneExplorerState.routeSessionPromise = null;
    gneExplorerState.inventoryVersion += 1;
}

function getLinkRegion(linkName) {
    const str = String(linkName || '').trim();
    if (!str) return 'Unknown';
    const prefix = str.charAt(0).toUpperCase();
    if (prefix === 'O') return 'West';
    if (prefix === 'A') return 'Center';
    if (prefix === 'C') return 'East';
    const match = str.match(/(?:^|[^A-Za-z0-9])([OAC])\d{2}/i) || str.match(/([OAC])\d{2}/i);
    if (match) {
        const p = match[1].toUpperCase();
        if (p === 'O') return 'West';
        if (p === 'A') return 'Center';
        if (p === 'C') return 'East';
    }
    return 'Unknown';
}

function syncRegionFilters(value = regionFilter.value || regionChartFilter.value || '') {
    if (regionFilter) regionFilter.value = value;
    if (regionChartFilter) regionChartFilter.value = value;
}

function renderAll() {
    // Populate wilaya filter dropdown from congestion data
    populateWilayaFilter();
    populateCongestionFilter();
    syncRegionFilters(regionFilter.value || regionChartFilter.value || '');
    // Show stats and charts with all data
    renderStats(mergedData);
    renderChart(mergedData);
    renderCongestionStats(mergedData);
    renderWilayaCongestionChart(mergedData);
    // Then apply filters (which will update everything including stats/charts)
    applyFiltersAndRender();
    if (overviewEmpty) overviewEmpty.classList.toggle('hidden', mergedData.length > 0);
    if (linksEmpty) linksEmpty.classList.add('hidden');
    controlsWrap.classList.remove('hidden');
    cardContainer.classList.remove('hidden');
    chartCard.classList.remove('hidden');
    congestionCard.classList.remove('hidden');
    statsRow.classList.remove('hidden');
    if (toggleUploadsBtn) {
        toggleUploadsBtn.classList.remove('hidden');
        if (toggleUploadsLabel) toggleUploadsLabel.textContent = 'Manage reports';
        if (toggleUploadsIcon) toggleUploadsIcon.style.transform = '';
    }
}

function updateWilayaDropdownLabel() {
    const count = selectedWilayas.size;
    let label = 'All Wilayas';
    let title = 'Filter by Wilayas';
    if (count === 0) {
        label = 'All Wilayas';
    } else if (count === 1) {
        const name = [...selectedWilayas][0];
        label = name;
        title = `Wilaya: ${name}`;
    } else if (count === 2) {
        const names = [...selectedWilayas].join(', ');
        label = names;
        title = `Wilayas: ${names}`;
    } else {
        label = `${count} Wilayas selected`;
        title = `Wilayas (${count}): ${[...selectedWilayas].join(', ')}`;
    }
    if (wilayaDropdownLabel) wilayaDropdownLabel.textContent = label;
    if (wilayaDropdownBtn) wilayaDropdownBtn.title = title;
    if (wilayaChartDropdownLabel) wilayaChartDropdownLabel.textContent = label;
    if (wilayaChartDropdownBtn) wilayaChartDropdownBtn.title = title;
}

function syncWilayaCheckboxes() {
    [wilayaOptionsList, wilayaChartOptionsList].forEach(optionsList => {
        if (!optionsList) return;
        optionsList.querySelectorAll('input[type="checkbox"]').forEach(checkbox => {
            checkbox.checked = selectedWilayas.has(checkbox.value);
        });
    });
}

function updateCongestionDropdownLabel() {
    if (!congestionDropdownLabel) return;
    const count = selectedCongestions.size;
    if (count === 0) {
        congestionDropdownLabel.textContent = 'All Congestion';
        if (congestionDropdownBtn) congestionDropdownBtn.title = 'Filter by Congestion';
    } else if (count === 1) {
        const name = [...selectedCongestions][0];
        congestionDropdownLabel.textContent = name;
        if (congestionDropdownBtn) congestionDropdownBtn.title = `Congestion: ${name}`;
    } else if (count === 2) {
        const names = [...selectedCongestions].join(', ');
        congestionDropdownLabel.textContent = names;
        if (congestionDropdownBtn) congestionDropdownBtn.title = `Congestion: ${names}`;
    } else {
        congestionDropdownLabel.textContent = `${count} selected`;
        if (congestionDropdownBtn) congestionDropdownBtn.title = `Congestion (${count}): ${[...selectedCongestions].join(', ')}`;
    }
}

function filterWilayaOptions(query, optionsList = wilayaOptionsList) {
    if (!optionsList) return;
    const q = (query || '').trim().toLowerCase();
    const items = optionsList.querySelectorAll('.multiselect-option');
    let visibleCount = 0;
    items.forEach(item => {
        const name = item.dataset.wilaya ? item.dataset.wilaya.toLowerCase() : '';
        if (!q || name.includes(q)) {
            item.classList.remove('hidden');
            visibleCount++;
        } else {
            item.classList.add('hidden');
        }
    });
    let emptyEl = optionsList.querySelector('.multiselect-empty');
    if (visibleCount === 0) {
        if (!emptyEl) {
            emptyEl = document.createElement('div');
            emptyEl.className = 'multiselect-empty';
            emptyEl.textContent = 'No matching wilayas';
            optionsList.appendChild(emptyEl);
        }
        emptyEl.classList.remove('hidden');
    } else if (emptyEl) {
        emptyEl.classList.add('hidden');
    }
}

function populateWilayaFilter() {
    if (!wilayaOptionsList) return;
    const selectedRegion = (regionFilter && regionFilter.value) || (regionChartFilter && regionChartFilter.value) || '';
    const wilayaCounts = {};
    mergedData.forEach(l => {
        if (selectedRegion && getLinkRegion(l.linkName) !== selectedRegion) return;
        const w = (l.congestion && l.congestion.wilaya && l.congestion.wilaya !== '—') ? l.congestion.wilaya : (l.wilaya && l.wilaya !== '—' ? l.wilaya : null);
        if (w) {
            wilayaCounts[w] = (wilayaCounts[w] || 0) + 1;
        }
    });

    const availableWilayas = Object.keys(wilayaCounts).sort();

    // Prune any selected wilayas that are not in the available wilayas
    const availableSet = new Set(availableWilayas);
    for (const w of selectedWilayas) {
        if (!availableSet.has(w)) {
            selectedWilayas.delete(w);
        }
    }

    const optionLists = [wilayaOptionsList, wilayaChartOptionsList].filter(Boolean);
    optionLists.forEach(optionsList => { optionsList.innerHTML = ''; });
    if (availableWilayas.length === 0) {
        optionLists.forEach(optionsList => {
            optionsList.innerHTML = '<div class="multiselect-empty">No wilayas available</div>';
        });
        updateWilayaDropdownLabel();
        return;
    }

    optionLists.forEach(optionsList => {
        availableWilayas.forEach(w => {
            const label = document.createElement('label');
            label.className = 'multiselect-option';
            label.dataset.wilaya = w;

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.value = w;
            checkbox.checked = selectedWilayas.has(w);
            checkbox.addEventListener('change', event => {
                if (event.target.checked) selectedWilayas.add(w);
                else selectedWilayas.delete(w);
                syncWilayaCheckboxes();
                updateWilayaDropdownLabel();
                currentPage = 1;
                applyFiltersAndRender();
            });

            const nameSpan = document.createElement('span');
            nameSpan.className = 'opt-name';
            nameSpan.textContent = w;

            const countSpan = document.createElement('span');
            countSpan.className = 'opt-count';
            countSpan.textContent = wilayaCounts[w];

            label.append(checkbox, nameSpan, countSpan);
            optionsList.appendChild(label);
        });
    });

    if (wilayaSearchInput && wilayaSearchInput.value) {
        filterWilayaOptions(wilayaSearchInput.value, wilayaOptionsList);
    }
    if (wilayaChartSearchInput && wilayaChartSearchInput.value) {
        filterWilayaOptions(wilayaChartSearchInput.value, wilayaChartOptionsList);
    }
    updateWilayaDropdownLabel();
}

function populateCongestionFilter() {
    if (!congestionOptionsList) return;
    const congestionOptions = [
        { value: 'No traffic recorded', label: 'No traffic recorded' },
        { value: '[00%-70%]', label: '00%-70%' },
        { value: '[70%-80%]', label: '70%-80%' },
        { value: '[80%-90%]', label: '80%-90%' },
        { value: '[90%-100%]', label: '90%-100%' }
    ];

    congestionOptionsList.innerHTML = '';

    congestionOptions.forEach(opt => {
        const label = document.createElement('label');
        label.className = 'multiselect-option';
        label.dataset.congestion = opt.value;

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = opt.value;
        checkbox.checked = selectedCongestions.has(opt.value);
        checkbox.addEventListener('change', (e) => {
            if (e.target.checked) {
                selectedCongestions.add(opt.value);
            } else {
                selectedCongestions.delete(opt.value);
            }
            updateCongestionDropdownLabel();
            currentPage = 1;
            applyFiltersAndRender();
        });

        const nameSpan = document.createElement('span');
        nameSpan.className = 'opt-name';
        nameSpan.textContent = opt.label;

        label.appendChild(checkbox);
        label.appendChild(nameSpan);
        congestionOptionsList.appendChild(label);
    });

    updateCongestionDropdownLabel();
}

function updateFreqDropdownLabel() {
    if (!freqDropdownLabel) return;
    const count = selectedFreqs.size;
    const labelFor = key => (freqColorMap[key] && freqColorMap[key].label) || key;
    if (count === 0) {
        freqDropdownLabel.textContent = 'All Frequencies';
        if (freqDropdownBtn) freqDropdownBtn.title = 'Filter by Frequency';
    } else if (count === 1) {
        const name = labelFor([...selectedFreqs][0]);
        freqDropdownLabel.textContent = name;
        if (freqDropdownBtn) freqDropdownBtn.title = `Frequency: ${name}`;
    } else if (count === 2) {
        const names = [...selectedFreqs].map(labelFor).join(', ');
        freqDropdownLabel.textContent = names;
        if (freqDropdownBtn) freqDropdownBtn.title = `Frequency: ${names}`;
    } else {
        freqDropdownLabel.textContent = `${count} selected`;
        if (freqDropdownBtn) freqDropdownBtn.title = `Frequency (${count}): ${[...selectedFreqs].map(labelFor).join(', ')}`;
    }
}

function populateFreqFilter() {
    if (!freqOptionsList) return;
    const freqOpts = [...new Set(mergedData.map(l => l.freqKey).filter(Boolean))];
    const available = freqOrder.filter(k => freqOpts.includes(k));

    freqOptionsList.innerHTML = '';

    available.forEach(key => {
        const info = freqColorMap[key] || { label: key };
        const label = document.createElement('label');
        label.className = 'multiselect-option';
        label.dataset.freq = key;

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = key;
        checkbox.checked = selectedFreqs.has(key);
        checkbox.addEventListener('change', (e) => {
            if (e.target.checked) {
                selectedFreqs.add(key);
            } else {
                selectedFreqs.delete(key);
            }
            updateFreqDropdownLabel();
            currentPage = 1;
            applyFiltersAndRender();
        });

        const nameSpan = document.createElement('span');
        nameSpan.className = 'opt-name';
        nameSpan.textContent = info.label;

        label.appendChild(checkbox);
        label.appendChild(nameSpan);
        freqOptionsList.appendChild(label);
    });

    updateFreqDropdownLabel();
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

function isNoTrafficLink(congestion) {
    if (!congestion) return false;
    if (congestion.isNoTraffic === true) return true;
    const rang = String(congestion.rang || '').trim().toLowerCase();
    if (rang === 'no traffic recorded' || rang === '[no traffic recorded]' ||
        rang === 'no traffic' || rang === '[no traffic]' ||
        rang === 'na' || rang === '[na]' || rang === 'n/a' || rang === '[n/a]') {
        return true;
    }
    const bwUtil = String(congestion.bwUtil !== undefined && congestion.bwUtil !== null ? congestion.bwUtil : '').trim().toLowerCase();
    if (bwUtil === 'na' || bwUtil === 'n/a' || bwUtil === 'null' || bwUtil === 'nan') {
        return true;
    }
    const bwKbps = String(congestion.bwKbps !== undefined && congestion.bwKbps !== null ? congestion.bwKbps : '').trim().toLowerCase();
    if (bwKbps === 'na' || bwKbps === 'n/a') {
        return true;
    }
    const drop = String(congestion.drop !== undefined && congestion.drop !== null ? congestion.drop : '').trim().toLowerCase();
    if (drop === 'na' || drop === 'n/a') {
        return true;
    }
    if (congestion.bwUtil === null || congestion.bwUtil === undefined || isNaN(parseFloat(congestion.bwUtil))) {
        return true;
    }
    return false;
}

function renderCongestionStats(links) {
    let cNA = 0, c00 = 0, c70 = 0, c80 = 0, c90 = 0;
    links.forEach(l => {
        if (l.congestion) {
            if (isNoTrafficLink(l.congestion)) {
                cNA++;
            } else {
                const util = parseFloat(l.congestion.bwUtil);
                if (!isNaN(util) && util >= 0) {
                    if (util >= 90) c90++;
                    else if (util >= 80) c80++;
                    else if (util >= 70) c70++;
                    else c00++;
                } else {
                    cNA++;
                }
            }
        }
    });
    const totalCongested = c70 + c80 + c90;
    if (congNA) congNA.textContent = cNA;
    if (cong00) cong00.textContent = c00;
    if (cong70) cong70.textContent = c70;
    if (cong80) cong80.textContent = c80;
    if (cong90) cong90.textContent = c90;
    if (congTotal) congTotal.textContent = totalCongested;

    // Update chart - show No Traffic + all 4 ranges
    const ctx = document.getElementById('congestionChart').getContext('2d');
    if (congestionChartInstance) { congestionChartInstance.destroy(); congestionChartInstance = null; }
    const isDark = getTheme() === 'dark';
    const gridColor = isDark ? '#2e2e44' : '#e8ecf4';
    const textColor = isDark ? '#a8a8b8' : '#6b6b7a';
    congestionChartInstance = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: ['No Traffic', '00%-70%', '70%-80%', '80%-90%', '90%-100%'],
            datasets: [{
                label: 'Links',
                data: [cNA, c00, c70, c80, c90],
                backgroundColor: ['#757575', '#4caf50', '#ff9800', '#f44336', '#b71c1c'],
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
    const selectedRegion = regionChartFilter && regionChartFilter.value ? regionChartFilter.value : (regionFilter && regionFilter.value ? regionFilter.value : '');
    const regionFilteredLinks = selectedRegion ? links.filter(link => getLinkRegion(link.linkName) === selectedRegion) : links;

    // Group links by wilaya and count links in each congestion range
    const wilayaData = {};
    regionFilteredLinks.forEach(l => {
        const wilaya = (l.congestion && l.congestion.wilaya && l.congestion.wilaya !== '—') ? l.congestion.wilaya : (l.wilaya && l.wilaya !== '—' ? l.wilaya : null);
        if (wilaya) {
            if (!wilayaData[wilaya]) {
                wilayaData[wilaya] = { 'no-traffic': 0, '00-70': 0, '70-80': 0, '80-90': 0, '90-100': 0 };
            }
            if (isNoTrafficLink(l.congestion)) {
                wilayaData[wilaya]['no-traffic']++;
            } else {
                const util = l.congestion ? (parseFloat(l.congestion.bwUtil) || 0) : 0;
                if (util < 70) wilayaData[wilaya]['00-70']++;
                else if (util < 80) wilayaData[wilaya]['70-80']++;
                else if (util < 90) wilayaData[wilaya]['80-90']++;
                else wilayaData[wilaya]['90-100']++;
            }
        }
    });

    // Calculate totals per wilaya
    const wilayaArray = Object.entries(wilayaData)
        .map(([wilaya, data]) => ({
            wilaya,
            'no-traffic': data['no-traffic'],
            '00-70': data['00-70'],
            '70-80': data['70-80'],
            '80-90': data['80-90'],
            '90-100': data['90-100'],
            totalLinks: data['no-traffic'] + data['00-70'] + data['70-80'] + data['80-90'] + data['90-100'],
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
    const dataNoTraffic = wilayaArray.map(w => w['no-traffic']);
    const data00_70 = wilayaArray.map(w => w['00-70']);
    const data70_80 = wilayaArray.map(w => w['70-80']);
    const data80_90 = wilayaArray.map(w => w['80-90']);
    const data90_100 = wilayaArray.map(w => w['90-100']);

    // Grow the chart vertically so every Wilaya label stays readable
    const wilayaWrap = document.querySelector('.chart-wrap-wilaya');
    if (wilayaWrap) wilayaWrap.style.height = `${Math.max(420, wilayaArray.length * 22)}px`;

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
                    label: 'No Traffic',
                    data: dataNoTraffic,
                    backgroundColor: '#757575',
                    borderRadius: [4, 0, 0, 4],
                    borderSkipped: false,
                },
                {
                    label: '00%-70%',
                    data: data00_70,
                    backgroundColor: '#4caf50',
                    borderRadius: 0,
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
                    type: wilayaChartScaleMode,
                    stacked: true,
                    grid: { color: gridColor, drawBorder: false },
                    ticks: { color: textColor, font: { size: 11 } },
                    min: wilayaChartScaleMode === 'logarithmic' ? 1 : 0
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
                        ctx.globalBackhaul = 0.8;
                        ctx.fillText(String(value), xPos, yPos);
                        ctx.globalBackhaul = 1;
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
    const regionVal = regionFilter.value;
    const vendorVal = vendorFilter.value;
    const typeVal = typeFilter.value;
    const sortVal = sortSelect.value;
    const mismatchOnly = mismatchFilter ? mismatchFilter.checked : false;

    let filtered = mergedData;
    // Apply search
    if (search) {
        filtered = filtered.filter(l =>
            String(l.linkName || '').toLowerCase().includes(search) ||
            String(l.srcNE || '').toLowerCase().includes(search) ||
            String(l.sinkNE || '').toLowerCase().includes(search)
        );
    }
    // Apply region filter
    if (regionVal) {
        filtered = filtered.filter(l => getLinkRegion(l.linkName) === regionVal);
    }
    // Apply wilaya multi-select filter
    if (selectedWilayas.size > 0) {
        filtered = filtered.filter(l => {
            const linkWilaya = (l.congestion && l.congestion.wilaya) || l.wilaya;
            return selectedWilayas.has(linkWilaya);
        });
    }
    if (vendorVal) filtered = filtered.filter(l => (l.vendor || 'Huawei') === vendorVal);
    // Apply frequency multi-select filter
    if (selectedFreqs.size > 0) filtered = filtered.filter(l => selectedFreqs.has(l.freqKey));
    // Apply type filter
    if (typeVal) filtered = filtered.filter(l => l.type === typeVal);
    // Apply congestion multi-select filter
    if (selectedCongestions.size > 0) {
        filtered = filtered.filter(l => {
            const isNT = isNoTrafficLink(l.congestion);
            if (selectedCongestions.has('No traffic recorded')) {
                if (isNT) return true;
            }
            if (isNT) return false;
            const rang = (l.congestion && l.congestion.rang) || '[00%-70%]';
            return selectedCongestions.has(rang);
        });
    }
    // Apply mismatch filter (frequency or channel spacing mismatches)
    if (mismatchOnly) {
        filtered = filtered.filter(l => l.freqMismatch || l.otaMismatch);
    }

    // Apply sorting
    switch (sortVal) {
        case 'bwUtil-desc':
            filtered.sort((a, b) => {
                const aVal = a.congestion && !isNoTrafficLink(a.congestion) ? (parseFloat(a.congestion.bwUtil) || 0) : -1;
                const bVal = b.congestion && !isNoTrafficLink(b.congestion) ? (parseFloat(b.congestion.bwUtil) || 0) : -1;
                return bVal - aVal;
            });
            break;
        case 'bwUtil-asc':
            filtered.sort((a, b) => {
                const aVal = a.congestion && !isNoTrafficLink(a.congestion) ? (parseFloat(a.congestion.bwUtil) || 0) : -1;
                const bVal = b.congestion && !isNoTrafficLink(b.congestion) ? (parseFloat(b.congestion.bwUtil) || 0) : -1;
                return aVal - bVal;
            });
            break;
        case 'drop-desc':
            filtered.sort((a, b) => {
                const aVal = a.congestion && !isNoTrafficLink(a.congestion) ? (parseFloat(a.congestion.drop) || 0) : -1;
                const bVal = b.congestion && !isNoTrafficLink(b.congestion) ? (parseFloat(b.congestion.drop) || 0) : -1;
                return bVal - aVal;
            });
            break;
        case 'drop-asc':
            filtered.sort((a, b) => {
                const aVal = a.congestion && !isNoTrafficLink(a.congestion) ? (parseFloat(a.congestion.drop) || 0) : -1;
                const bVal = b.congestion && !isNoTrafficLink(b.congestion) ? (parseFloat(b.congestion.drop) || 0) : -1;
                return aVal - bVal;
            });
            break;
        case 'name-asc':
            filtered.sort((a, b) => String(a.linkName || '').localeCompare(String(b.linkName || '')));
            break;
        case 'name-desc':
            filtered.sort((a, b) => String(b.linkName || '').localeCompare(String(a.linkName || '')));
            break;
        case 'rang':
            // Sort by the rang string (No traffic < [00%-70%] < [70%-80%] < [80%-90%] < [90%-100%])
            const rangOrder = {
                'No traffic recorded': -1,
                '[No traffic recorded]': -1,
                'No traffic': -1,
                '[No traffic]': -1,
                'NA': -1,
                '[00%-70%]': 0,
                '[70%-80%]': 1,
                '[80%-90%]': 2,
                '[90%-100%]': 3
            };
            filtered.sort((a, b) => {
                const aRang = isNoTrafficLink(a.congestion) ? 'No traffic recorded' : ((a.congestion && a.congestion.rang) || '[00%-70%]');
                const bRang = isNoTrafficLink(b.congestion) ? 'No traffic recorded' : ((b.congestion && b.congestion.rang) || '[00%-70%]');
                const aOrd = rangOrder[aRang] !== undefined ? rangOrder[aRang] : 99;
                const bOrd = rangOrder[bRang] !== undefined ? rangOrder[bRang] : 99;
                return aOrd - bOrd;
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
    renderWilayaCongestionChart(filtered);

    // Update filter pills and dropdowns (only show relevant ones)
    updateFilterUI();

    // Paginate
    const totalPages = Math.ceil(filtered.length / pageSize);
    if (currentPage > totalPages) currentPage = totalPages || 1;
    const start = (currentPage - 1) * pageSize;
    const end = start + pageSize;
    const pageItems = filtered.slice(start, end);

    renderResults(pageItems, filtered.length);
    renderPagination(totalPages);
}

function updateFilterUI() {
    syncRegionFilters(regionFilter.value || regionChartFilter.value || '');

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

    const vendors = [...new Set(mergedData.map(l => l.vendor || 'Huawei'))];
    const currentVendor = vendorFilter.value;
    vendorFilter.innerHTML = '<option value="">All Vendors</option>';
    vendors.sort().forEach(vendor => {
        vendorFilter.innerHTML += `<option value="${vendor}" ${vendor === currentVendor ? 'selected' : ''}>${vendor}</option>`;
    });

    // Update frequency multi-select dropdown
    populateFreqFilter();

    // Wilaya dropdown is already populated, no need to update options
}

// Helper to determine High/Low based on frequency comparison
function parseFrequencyMHz(value) {
    const match = String(value ?? '').replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
    return match ? Number(match[0]) : NaN;
}

function getHighLowInfo(srcFreqMHz, skFreqMHz) {
    const srcNum = parseFrequencyMHz(srcFreqMHz);
    const skNum = parseFrequencyMHz(skFreqMHz);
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

function getStationLabels(srcStation, skStation, highLow) {
    const sourceAvailable = isStationAvailable(srcStation);
    const sinkAvailable = isStationAvailable(skStation);
    const sourceRole = String(srcStation).toLowerCase().includes('high') ? 'high' : (String(srcStation).toLowerCase().includes('low') ? 'low' : null);
    const sinkRole = String(skStation).toLowerCase().includes('high') ? 'high' : (String(skStation).toLowerCase().includes('low') ? 'low' : null);
    const duplicateRole = sourceRole && sinkRole && sourceRole === sinkRole && (highLow.srcIsHigh || highLow.skIsHigh);
    const sourceLabel = sourceAvailable && !duplicateRole
        ? srcStation
        : (highLow.srcIsHigh ? 'TX high' : (highLow.skIsHigh ? 'TX low' : '—'));
    const sinkLabel = sinkAvailable && !duplicateRole
        ? skStation
        : (highLow.skIsHigh ? 'TX high' : (highLow.srcIsHigh ? 'TX low' : '—'));
    return { sourceLabel, sinkLabel };
}

function formatOtaFrequency(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return '—';
    return number.toString();
}

function renderOtaPlan(plan) {
    if (!plan) {
        return `<details class="ota-plan">
            <summary><i class="fas fa-arrows-up-to-line"></i> OTA upgrade path</summary>
            <div class="ota-plan-body"><span class="ota-empty">No matching OTA channel for this link frequency.</span></div>
        </details>`;
    }
    const current = plan.current;
    const used = plan.used || {};
    const layers = [...(plan.layers || [])].sort((first, second) => second.cs - first.cs).map((layer, layerIndex) => {
        const capsules = (layer.channels || []).map(channel => {
            let state = '';
            let description = `${formatOtaFrequency(layer.cs)} MHz channel`;
            if (channel.isCurrent) {
                state = ' current';
                description = 'Current link frequency';
            } else if (channel.isUpgrade) {
                state = ' upgrade';
                description = 'Compatible upgrade destination';
            } else if (channel.isDowngrade || channel.isDowngradeable || (layer.cs < current.cs && channel.isAssociated)) {
                state = ' downgrade';
                description = 'Occupied + Downgradeable';
            } else if (channel.isAssociatedUpgrade) {
                state = ' associated-upgrade';
                description = 'Associated frequency that can also upgrade';
            } else if (channel.isAssociated) {
                state = ' associated';
                description = 'Associated / occupied';
            }
            const label = `${formatOtaFrequency(channel.low)} / ${formatOtaFrequency(channel.high)}`;
            return `<span class="ota-capsule ota-level-${Math.min(layerIndex, 5)}${state}" title="${description}">${label}</span>`;
        }).join('');
        return `<div class="ota-layer">
            <div class="ota-layer-label"><strong>${formatOtaFrequency(layer.cs)} MHz</strong><small>${layer.channels.length} channels</small></div>
            <div class="ota-capsules">${capsules}</div>
        </div>`;
    }).join('');
    return `<details class="ota-plan" open>
        <summary><i class="fas fa-arrows-up-to-line"></i> OTA frequency layers <span>${plan.band} · current ${formatOtaFrequency(current.cs)} MHz</span></summary>
        <div class="ota-plan-body">
            <div class="ota-current">Used by this link: <strong>Source ${formatOtaFrequency(used.source)} · Sink ${formatOtaFrequency(used.sink)}</strong></div>
            <div class="ota-legend">
                <span><b class="legend-dot current-dot"></b> Current link</span>
                <span><b class="legend-dot downgrade-dot"></b> Occupied + Downgradeable</span>
                <span><b class="legend-dot upgrade-dot"></b> Upgrade destination</span>
                <span><b class="legend-dot neutral-dot"></b> Available</span>
            </div>
            <div class="ota-layers">${layers}</div>
        </div>
    </details>`;
}

function renderOtaMismatch(mismatch) {
    if (!mismatch) return '';
    const otaCs = mismatch.otaCs == null ? 'not found' : `${mismatch.otaCs} MHz`;
    return `<div class="ota-mismatch"><i class="fas fa-triangle-exclamation"></i> MLR CS ${mismatch.mlrCs} MHz does not match OTA plan CS ${otaCs}</div>`;
}

function renderResults(items, totalCount) {
    if (items.length === 0) {
        cardEmpty.classList.remove('hidden');
        resultCount.textContent = '0 results';
        cardGrid.classList.add('hidden');
        if (tableWrap) tableWrap.classList.add('hidden');
        cardContainer.classList.remove('hidden');
        return;
    }
    cardEmpty.classList.add('hidden');
    resultCount.textContent = `${totalCount} results (page ${currentPage}/${Math.ceil(totalCount / pageSize)})`;

    if (currentView === 'cards') {
        if (tableWrap) tableWrap.classList.add('hidden');
        cardGrid.classList.remove('hidden');
        renderCards(items);
    } else {
        cardGrid.classList.add('hidden');
        if (tableWrap) tableWrap.classList.remove('hidden');
        renderTable(items);
    }
    cardContainer.classList.remove('hidden');
}

function makeDisplayReport(title, sections) {
    return {
        title,
        sections: sections
            .map(section => ({
                title: section.title,
                fields: section.fields
                    .filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== '')
                    .map(([label, value]) => [String(label), String(value).trim() || '—']),
            }))
            .filter(section => section.fields.length)
    };
}

function getDisplayFieldLabel(label) {
    const labels = {
        'Src Equip': 'Source Equipment',
        'Sink Equip': 'Sink Equipment',
        'Src Station': 'Source Station',
        'Sink Station': 'Sink Station',
        'Src Freq (MHz)': 'Source Frequency (MHz)',
        'Sink Freq (MHz)': 'Sink Frequency (MHz)',
        'Tx Power': 'Source Tx Power',
        'Rx Power': 'Source Rx Power',
    };
    return labels[label] || label;
}

function getVisibleElementText(element) {
    if (element.tagName === 'DETAILS' && !element.open) {
        return element.querySelector('summary')?.innerText.trim() || '';
    }
    return element.innerText.trim();
}

function getFrequencyPlanSummary(planElement) {
    if (planElement.querySelector('.ota-empty')) return [];

    const fields = [];
    const usedText = planElement.querySelector('.ota-current strong')?.innerText.trim() || '';
    const usedMatch = usedText.match(/Source\s+(.+?)\s*[·/]\s*Sink\s+(.+)$/i);
    if (usedMatch) {
        fields.push(['Used frequency', `Source ${usedMatch[1]} MHz · Sink ${usedMatch[2]} MHz`]);
    }

    const summaryText = planElement.querySelector('summary span')?.innerText.trim() || '';
    const cs = summaryText.match(/\bcurrent\s+(.+)$/i)?.[1]?.trim();
    if (cs) fields.push(['Current CS', cs]);

    const upgradesBySpacing = new Map();
    [...planElement.querySelectorAll('.ota-capsule.upgrade, .ota-capsule.associated-upgrade')]
        .forEach(channel => {
            const channelSpacing = channel.closest('.ota-layer')?.querySelector('.ota-layer-label strong')?.innerText.trim();
            const frequencyPair = channel.innerText.trim();
            if (!channelSpacing || !frequencyPair) return;
            const frequencies = upgradesBySpacing.get(channelSpacing) || [];
            frequencies.push(frequencyPair);
            upgradesBySpacing.set(channelSpacing, frequencies);
        });
    const upgrades = [...upgradesBySpacing]
        .map(([channelSpacing, frequencies]) => `${channelSpacing}: ${frequencies.join(', ')} MHz`);
    if (upgrades.length) fields.push(['Possible upgrade', upgrades.join('; ')]);
    return fields;
}

function getLinkDisplayReport(container, title) {
    const sections = [];
    if (container.classList.contains('link-card')) {
        const heading = container.querySelector('.link-name');
        const headingClone = heading?.cloneNode(true);
        headingClone?.querySelectorAll('.vendor-badge, .mismatch-icon').forEach(element => element.remove());
        const linkName = headingClone?.innerText.trim() || title.replace(/^Link:\s*/, '');
        const headerFields = [];
        const vendor = heading?.querySelector('.vendor-badge')?.innerText.trim();
        const band = container.querySelector('.freq-badge')?.innerText.trim();
        if (vendor) headerFields.push(['Vendor', vendor]);
        if (band) headerFields.push(['Frequency band', band]);
        const mismatch = heading?.querySelector('.mismatch-icon')?.innerText.trim();
        if (mismatch) headerFields.push(['Frequency mismatch', mismatch]);
        sections.push({ title: 'Link', fields: [['Link name', linkName], ...headerFields] });

        const source = [];
        const sink = [];
        const other = [];
        container.querySelectorAll('.card-body .field').forEach(field => {
            const label = field.querySelector('.label')?.innerText.trim();
            const value = field.querySelector('.value')?.innerText.trim();
            if (!label || !value) return;
            const entry = [getDisplayFieldLabel(label), value];
            if (/^(src|source)\b/i.test(label)) source.push(entry);
            else if (/^(sk|sink)\b/i.test(label)) sink.push(entry);
            else other.push(entry);
        });
        if (other.length) sections.push({ title: 'Link details', fields: other });
        if (source.length) sections.push({ title: 'Source end', fields: source });
        if (sink.length) sections.push({ title: 'Sink end', fields: sink });

        const footer = [];
        const type = container.querySelector('.card-footer .type-badge')?.innerText.trim();
        const pla = container.querySelector('.card-footer .pla-id')?.innerText.trim();
        const radio = container.querySelector('.card-footer .radio-mode')?.innerText.trim();
        if (type) footer.push(['Type', type]);
        if (pla) footer.push(['PLA ID', pla]);
        if (radio) footer.push(['Radio mode', radio]);
        container.querySelectorAll('.congestion-info span').forEach(item => {
            const text = item.innerText.trim();
            const icon = item.querySelector('i')?.className || '';
            const label = icon.includes('fa-arrow-up') ? 'BW utilization'
                : icon.includes('fa-tachometer-alt') ? 'Throughput'
                    : icon.includes('fa-exclamation-circle') ? 'Drop' : 'Rang';
            if (text) footer.push([label, text]);
        });
        if (footer.length) sections.push({ title: 'Configuration & traffic', fields: footer });
        container.querySelectorAll('.ota-mismatch, .ota-plan').forEach(item => {
            if (item.classList.contains('ota-plan')) {
                const fields = getFrequencyPlanSummary(item);
                if (fields.length) sections.push({ title: 'Frequency plan', fields });
                return;
            }
            const text = getVisibleElementText(item);
            if (text) sections.push({ title: 'Frequency plan', fields: [['Details', text]] });
        });
        return makeDisplayReport(`Link: ${linkName}`, sections);
    }

    const table = container.closest('table');
    const headers = [...(table?.querySelectorAll('thead th') || [])].map(header => header.innerText.trim());
    const cells = [...container.children];
    const grouped = new Map([
        ['Link', []], ['Location', []], ['Radio', []], ['Capacity & traffic', []],
    ]);
    const linkName = cells[1]?.innerText.trim() || title.replace(/^Link:\s*/, '');
    cells.forEach((cell, index) => {
        const label = headers[index];
        const powerReadings = label === 'Tx / Rx Power'
            ? [...cell.querySelectorAll('.power-reading')].map(reading => reading.innerText.trim()).filter(Boolean)
            : [];
        const value = powerReadings.length ? powerReadings.join(' / ') : cell.innerText.trim();
        if (!label || !value || label.toLowerCase() === 'copy') return;
        if (label === 'Link Name') return;
        const group = ['Vendor', 'Band', 'Protection', 'Type'].includes(label) ? 'Link'
            : ['Wilaya'].includes(label) ? 'Location'
                : ['Frequency (MHz)', 'Tx / Rx Power', 'Radio Mode'].includes(label) ? 'Radio'
                    : 'Capacity & traffic';
        grouped.get(group).push([label, value]);
    });
    sections.push({ title: 'Link', fields: [['Link name', linkName], ...grouped.get('Link')] });
    grouped.forEach((fields, section) => {
        if (fields.length && section !== 'Link') sections.push({ title: section, fields });
    });
    const detailsRow = container.nextElementSibling;
    if (detailsRow && !detailsRow.classList.contains('hidden')) {
        detailsRow.querySelectorAll('.table-endpoint').forEach(endpoint => {
            const heading = endpoint.querySelector('h4')?.innerText.trim();
            const fields = [...endpoint.querySelectorAll('.table-details-grid .field')].map(field => [
                field.querySelector('.label')?.innerText.trim().replace(/:\s*$/, ''),
                field.querySelector('.value')?.innerText.trim(),
            ]).filter(([label, value]) => label && value);
            if (heading && fields.length) sections.push({ title: heading, fields });
        });
        const extraFields = [...detailsRow.querySelectorAll('.table-details-extra .field')].map(field => [
            field.querySelector('.label')?.innerText.trim().replace(/:\s*$/, ''),
            field.querySelector('.value')?.innerText.trim(),
        ]).filter(([label, value]) => label && value);
        if (extraFields.length) sections.push({ title: 'Additional displayed details', fields: extraFields });
        detailsRow.querySelectorAll('.ota-mismatch, .ota-plan').forEach(item => {
            if (item.classList.contains('ota-plan')) {
                const fields = getFrequencyPlanSummary(item);
                if (fields.length) sections.push({ title: 'Frequency plan', fields });
                return;
            }
            const text = getVisibleElementText(item);
            if (text) sections.push({ title: 'Frequency plan', fields: [['Details', text]] });
        });
    }
    return makeDisplayReport(`Link: ${linkName}`, sections);
}

function getReadableReportLines(report) {
    const layout = getFormattedReportLayout(report);
    const lines = [
        { kind: 'brand', text: 'MICROWAVE LINK ANALYZER', depth: 0 },
        { kind: 'title', text: layout.heading, depth: 0 },
    ];
    layout.metadata.forEach(([label, value]) => {
        lines.push({ kind: 'metadata', label, value, depth: 0 });
    });
    layout.sections.forEach(section => {
        lines.push({ kind: 'section', text: section.title, depth: 0 });
        section.fields.forEach(([label, value]) => lines.push({ kind: 'field', label, value, depth: 1 }));
    });
    return lines;
}

function getFormattedReportLayout(report) {
    const title = report.title.trim();
    const linkTitle = title.match(/^Link:\s*(.+)$/i);
    const pathTitle = title.match(/^Path:\s*(.+)$/i);
    const pathsTitle = title.match(/^Paths from\s+(.+)$/i);
    const linkSection = report.sections.find(section => section.title.toLowerCase() === 'link');
    const metadata = [];
    const excludedHeaderLabels = new Set(['link name', 'vendor', 'frequency band', 'band', 'frequency mismatch']);
    if (linkSection) {
        linkSection.fields.forEach(([label, value]) => {
            const normalizedLabel = label.trim().toLowerCase();
            if (normalizedLabel === 'vendor' || normalizedLabel === 'band' || normalizedLabel === 'frequency band') {
                if (value) metadata.push([normalizedLabel === 'vendor' ? 'Vendor' : 'Band', value]);
            } else if (normalizedLabel === 'frequency mismatch' && value) {
                metadata.push(['Frequency mismatch', '']);
            }
        });
    }

    const sections = [];
    report.sections.forEach(section => {
        const sectionTitle = section.title.toLowerCase() === 'link' ? 'Link details' : section.title;
        const existingSection = sections.find(item => item.title.toLowerCase() === sectionTitle.toLowerCase());
        const targetSection = existingSection || {
            title: sectionTitle,
            originalTitle: section.title.toLowerCase() === 'link' ? 'Link details' : section.title,
            fields: [],
        };
        if (!existingSection) sections.push(targetSection);
        targetSection.fields.push(...section.fields.filter(([label, value]) => {
            if (!label || value === null || value === undefined || !String(value).trim()) return false;
            return section.title.toLowerCase() !== 'link' || !excludedHeaderLabels.has(label.trim().toLowerCase());
        }));
    });
    const hasSourceFrequency = sections.some(section =>
        /^source(?: end)?$/i.test(section.originalTitle) &&
        section.fields.some(([label]) => /frequency/i.test(label))
    );
    const hasSinkFrequency = sections.some(section =>
        /^sink(?: end)?$/i.test(section.originalTitle) &&
        section.fields.some(([label]) => /frequency/i.test(label))
    );
    const seenFields = new Set();
    const formattedSections = sections.map(section => {
        const fields = section.fields.filter(([label, value]) => {
            if (/^frequency plan$/i.test(section.originalTitle) &&
                /^used frequency$/i.test(label) && hasSourceFrequency && hasSinkFrequency) return false;
            const key = `${section.originalTitle.toLowerCase()}\u0000${label.trim().toLowerCase()}\u0000${String(value).trim().toLowerCase()}`;
            if (seenFields.has(key)) return false;
            seenFields.add(key);
            return true;
        });
        return { title: section.title, fields };
    }).filter(section => section.fields.length);

    const heading = linkTitle ? linkTitle[1]
        : pathTitle ? `Network path — ${pathTitle[1]}`
            : pathsTitle ? `Network paths from ${pathsTitle[1]}`
                : title;
    return { heading, metadata, sections: formattedSections };
}

function getCompleteDataText(report) {
    const layout = getFormattedReportLayout(report);
    const lines = ['MICROWAVE LINK ANALYZER', layout.heading];
    const metadata = layout.metadata.map(([label, value]) => value ? `${label.toUpperCase()} : ${value}` : label.toUpperCase());
    if (metadata.length) lines.push(metadata.join('   '));
    layout.sections.forEach(section => {
        lines.push('', section.title.toUpperCase());
        for (let index = 0; index < section.fields.length; index += 2) {
            const row = section.fields.slice(index, index + 2)
                .map(([label, value]) => `${label} : ${String(value).trim().replace(/\s*\n\s*/g, ' ')}`);
            lines.push(row.join('  |  '));
        }
    });
    return lines.join('\n');
}

function getReportMetricColor(label, value) {
    const normalizedLabel = String(label || '').toLowerCase();
    const normalizedValue = String(value || '').toLowerCase();
    const frequency = Object.values(freqColorMap).find(item =>
        normalizedValue.includes(item.label.toLowerCase())
    );
    if (frequency && /frequency|band/i.test(normalizedLabel)) {
        return frequency.cls === 'yellow' ? '#a87300' : frequency.bg;
    }

    if (/\brsl\b/i.test(normalizedLabel)) {
        const readings = String(value).match(/-?\d+(?:\.\d+)?/g)?.map(Number) || [];
        if (readings.length) {
            const rslColors = {
                'rsl-excellent': '#2e7d32',
                'rsl-good': '#78a91f',
                'rsl-fair': '#c39b00',
                'rsl-weak': '#e67e22',
                'rsl-poor': '#c62828',
            };
            return rslColors[getGneRslClass(...readings)] || null;
        }
    }

    if (/\bbw\b|bandwidth|utilization/i.test(normalizedLabel) || /% avg bw/i.test(normalizedValue)) {
        const utilization = normalizedValue.match(/-?\d+(?:\.\d+)?/)?.[0];
        const utilizationClass = utilization === undefined ? 'util-na' : getGneUtilizationClass(utilization);
        const utilizationColors = {
            'util-low': '#2e7d32',
            'util-mid': '#ff9800',
            'util-high': '#f44336',
            'util-critical': '#b71c1c',
            'util-na': '#757575',
        };
        return utilizationColors[utilizationClass] || null;
    }
    return null;
}

function getFormattedDataHtml(report) {
    const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
    const rootStyle = getComputedStyle(document.documentElement);
    const gneExplorer = document.querySelector('.gne-explorer');
    const gneTheme = getComputedStyle(gneExplorer || document.documentElement);
    const palette = {
        accent: rootStyle.getPropertyValue('--accent').trim() || '#d64545',
        background: rootStyle.getPropertyValue('--surface').trim() || '#ffffff',
        surface: rootStyle.getPropertyValue('--surface2').trim() || '#f3f6f8',
        text: rootStyle.getPropertyValue('--text').trim() || '#102a43',
        muted: rootStyle.getPropertyValue('--text2').trim() || '#627d98',
        border: rootStyle.getPropertyValue('--border').trim() || '#d9e2ec',
        gneGreen: gneTheme.getPropertyValue('--gne-green').trim() || '#187b62',
    };
    const layout = getFormattedReportLayout(report);
    const getBadgeColors = value => {
        const normalized = String(value || '').toLowerCase();
        const isDark = getTheme() === 'dark';
        if (normalized.includes('nokia')) {
            return isDark
                ? { background: 'rgba(66, 165, 245, 0.18)', color: '#42a5f5', border: 'rgba(66, 165, 245, 0.35)' }
                : { background: 'rgba(25, 118, 210, 0.12)', color: '#1976d2', border: 'rgba(25, 118, 210, 0.25)' };
        }
        if (normalized.includes('huawei')) {
            return isDark
                ? { background: 'rgba(239, 83, 80, 0.18)', color: '#ef5350', border: 'rgba(239, 83, 80, 0.35)' }
                : { background: 'rgba(211, 47, 47, 0.12)', color: '#d32f2f', border: 'rgba(211, 47, 47, 0.25)' };
        }
        const frequency = Object.values(freqColorMap).find(item => item.label.toLowerCase() === normalized);
        if (frequency) {
            return {
                background: frequency.bg,
                color: frequency.cls === 'yellow' ? '#1a1a1a' : '#ffffff',
                border: frequency.bg,
            };
        }
        return { background: palette.surface, color: palette.text, border: palette.border };
    };
    const renderBadge = (value, label) => {
        const colors = getBadgeColors(value);
        return `<span style="display:inline-block;color:${palette.text};font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.5"><strong style="color:${palette.muted};font-size:13px;letter-spacing:.1px">${escapeHtml(label.toUpperCase())} :</strong> <span style="padding:2px 6px;border-radius:3px;background:${colors.background};color:${colors.color};font-size:13px;font-weight:700">${escapeHtml(value)}</span></span>`;
    };
    const renderValue = (label, value) => {
        if (/^route highlight$/i.test(label)) {
            return String(value).split(/\s*·\s*/).map(tag => {
                const color = /lowest bw/i.test(tag) ? palette.gneGreen : palette.accent;
                return `<span style="color:${color};font-weight:700">${escapeHtml(tag)}</span>`;
            }).join(' <span style="color:${palette.muted}">·</span> ');
        }
        const color = getReportMetricColor(label, value);
        const formattedValue = escapeHtml(String(value)).replace(/\n/g, '<br>');
        return color ? `<span style="color:${color};font-weight:700">${formattedValue}</span>` : formattedValue;
    };
    const renderFields = (fields, compact = false) => fields.map(([label, value]) =>
        `<div style="display:inline-block;vertical-align:top;box-sizing:border-box;width:${compact ? '100%' : '48%'};min-width:${compact ? '0' : '220px'};max-width:100%;margin:0 1% 5px 0;color:${palette.text};font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.5;overflow-wrap:anywhere"><strong style="color:${palette.muted};font-size:13px">${escapeHtml(label)} :</strong> ${renderValue(label, value)}</div>`
    ).join('');
    const renderSection = (section, fields) => {
        const sectionHeading = `<h3 style="margin:14px 0 5px;padding:0 0 4px;border-bottom:1px solid ${palette.border};color:${palette.accent};font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:700;line-height:1.35;letter-spacing:.25px;text-transform:uppercase">${escapeHtml(section)}</h3>`;
        return `<section>${sectionHeading}<div style="font-size:0">${renderFields(fields)}</div></section>`;
    };
    const sections = [];
    for (let index = 0; index < layout.sections.length; index += 1) {
        const section = layout.sections[index];
        const isSourceSection = /^Source(?: end)?$/i.test(section.title);
        const nextSection = layout.sections[index + 1];
        const isSinkSection = /^Sink(?: end)?$/i.test(nextSection?.title || '');
        if (isSourceSection && isSinkSection) {
            const endpointMarkup = [section, nextSection].map(endpoint =>
                `<div style="display:inline-block;vertical-align:top;box-sizing:border-box;width:48%;min-width:250px;max-width:100%;margin:0 1% 5px 0;padding:8px 10px;border-left:2px solid ${palette.accent};background:${palette.surface}"><h4 style="margin:0 0 4px;color:${palette.accent};font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:700;line-height:1.35;text-transform:uppercase">${escapeHtml(endpoint.title)}</h4><div style="font-size:0">${renderFields(endpoint.fields, true)}</div></div>`
            ).join('');
            sections.push(`<div style="margin-top:8px;font-size:0">${endpointMarkup}</div>`);
            index += 1;
            continue;
        }
        sections.push(renderSection(section.title, section.fields));
    }
    const metadata = layout.metadata.map(([label, value]) =>
        value ? renderBadge(value, label) : `<span style="display:inline-block;margin-right:12px;color:${palette.accent};font-family:Arial,Helvetica,sans-serif;font-size:12px;font-weight:700">${escapeHtml(label.toUpperCase())}</span>`
    ).join('&nbsp;&nbsp;&nbsp;');
    return `<html><body><div style="max-width:820px;margin:0;padding:14px 16px;background:${palette.background};color:${palette.text};font-family:Arial,Helvetica,sans-serif"><div style="margin:0 0 8px;padding:0 0 8px;border-bottom:2px solid ${palette.accent}"><div style="margin:0 0 3px;color:${palette.muted};font-size:11px;font-weight:700;line-height:1.3;letter-spacing:.9px">MICROWAVE LINK ANALYZER</div><div style="margin:0;color:${palette.text};font-size:22px;font-weight:700;line-height:1.25">${escapeHtml(layout.heading)}</div>${metadata ? `<div style="margin-top:5px">${metadata}</div>` : ''}</div>${sections.join('')}</div></body></html>`;
}

async function copyFormattedData(report, html = getFormattedDataHtml(report)) {
    const text = getCompleteDataText(report);
    if (navigator.clipboard?.write && window.ClipboardItem) {
        const item = new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([text], { type: 'text/plain' }),
        });
        await navigator.clipboard.write([item]);
        return;
    }
    if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return;
    }
    throw new Error('Clipboard access is unavailable in this browser');
}

function wrapCanvasText(context, text, maxWidth) {
    const lines = [];
    String(text).split('\n').forEach(sourceLine => {
        let line = '';
        for (const character of sourceLine) {
            const candidate = line + character;
            if (line && context.measureText(candidate).width > maxWidth) {
                lines.push(line);
                line = character;
            } else {
                line = candidate;
            }
        }
        lines.push(line);
    });
    return lines;
}

async function createDataImageBlob(report) {
    const reportLines = getReadableReportLines(report);
    const theme = getComputedStyle(document.documentElement);
    const palette = {
        page: theme.getPropertyValue('--bg').trim() || '#eef3f7',
        surface: theme.getPropertyValue('--surface').trim() || '#ffffff',
        surfaceAlt: theme.getPropertyValue('--surface2').trim() || '#f3f6f8',
        text: theme.getPropertyValue('--text').trim() || '#102a43',
        muted: theme.getPropertyValue('--text2').trim() || '#627d98',
        accent: theme.getPropertyValue('--accent').trim() || '#d64545',
        border: theme.getPropertyValue('--border').trim() || '#d9e2ec',
    };
    const gneExplorer = document.querySelector('.gne-explorer');
    const gneTheme = getComputedStyle(gneExplorer || document.documentElement);
    palette.gneGreen = gneTheme.getPropertyValue('--gne-green').trim() || '#187b62';
    const width = 1000;
    const padding = 28;
    const scale = 2;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Image rendering is unavailable in this browser');

    const layout = reportLines.map(line => {
        if (line.kind === 'section') return { ...line, height: 40, wrappedLabel: [] };
        if (line.kind === 'metadata') {
            context.font = '700 13px Arial, sans-serif';
            const labelLines = wrapCanvasText(context, `${line.label.toUpperCase()} :`, 210);
            context.font = '700 14px Arial, sans-serif';
            const valueLines = wrapCanvasText(context, line.value, width - padding * 2 - 270);
            return { ...line, height: Math.max(38, Math.max(labelLines.length, valueLines.length) * 19 + 14), labelLines, valueLines };
        }
        if (line.kind === 'brand') return { ...line, height: 22 };
        if (line.kind === 'title') return { ...line, height: 48 };
        context.font = '600 13px Arial, sans-serif';
        const labelLines = wrapCanvasText(context, line.label, 210);
        context.font = '13px Arial, sans-serif';
        const valueLines = wrapCanvasText(context, line.value, width - padding * 2 - 270);
        return { ...line, height: Math.max(34, Math.max(labelLines.length, valueLines.length) * 19 + 10), labelLines, valueLines };
    });
    const contentHeight = layout.reduce((height, line) => height + line.height, 0);
    const height = padding * 2 + contentHeight + 20;
    if (height * scale > 30000) {
        throw new Error('This is too much data for one clipboard image. Copy it as text instead.');
    }
    canvas.width = width * scale;
    canvas.height = height * scale;
    context.scale(scale, scale);

    context.fillStyle = palette.page;
    context.fillRect(0, 0, width, height);
    context.fillStyle = palette.surface;
    context.beginPath();
    context.roundRect(8, 8, width - 16, height - 16, 12);
    context.fill();
    let y = padding;
    layout.forEach((line, index) => {
        if (line.kind === 'section') {
            y += 6;
            context.fillStyle = palette.surfaceAlt;
            context.fillRect(padding, y, width - padding * 2, 27);
            context.fillStyle = palette.accent;
            context.fillRect(padding, y, 4, 27);
            context.font = '700 14px Arial, sans-serif';
            context.fillStyle = palette.text;
            context.fillText(line.text, padding + 12 + line.depth * 8, y + 18);
        } else if (line.kind === 'brand') {
            context.fillStyle = palette.muted;
            context.font = '700 11px Arial, sans-serif';
            context.fillText(line.text, padding, y + 13);
            context.fillStyle = palette.accent;
            context.fillRect(padding, y + 19, width - padding * 2, 3);
        } else if (line.kind === 'title') {
            context.fillStyle = palette.text;
            context.font = '700 22px Arial, sans-serif';
            context.fillText(line.text, padding, y + 31);
        } else {
            context.fillStyle = index % 2 ? palette.surfaceAlt : palette.surface;
            context.fillRect(padding, y, width - padding * 2, line.height);
            const indent = line.kind === 'metadata' ? 0 : Math.min(line.depth * 16, 64);
            context.font = '600 13px Arial, sans-serif';
            context.fillStyle = palette.muted;
            line.labelLines.forEach((label, lineIndex) => {
                context.fillText(label, padding + 12 + indent, y + 20 + lineIndex * 18);
            });
            context.font = line.kind === 'metadata' ? '700 14px Arial, sans-serif' : '13px Arial, sans-serif';
            context.fillStyle = palette.text;
            if (line.label === 'Route highlight') {
                let x = padding + 240 + indent;
                String(line.value).split(/\s*·\s*/).forEach((tag, tagIndex) => {
                    if (tagIndex) {
                        context.fillStyle = palette.muted;
                        context.fillText(' · ', x, y + 20);
                        x += context.measureText(' · ').width;
                    }
                    context.fillStyle = /lowest bw/i.test(tag) ? palette.gneGreen : palette.accent;
                    context.fillText(tag, x, y + 20);
                    x += context.measureText(tag).width;
                });
            } else {
                const metricColor = getReportMetricColor(line.label, line.value);
                if (metricColor) context.fillStyle = metricColor;
                line.valueLines.forEach((value, lineIndex) => {
                    context.fillText(value, padding + 240 + indent, y + 20 + lineIndex * 19);
                });
            }
            context.fillStyle = palette.border;
            context.fillRect(padding, y + line.height - 1, width - padding * 2, 1);
        }
        y += line.height;
    });

    return new Promise((resolve, reject) => {
        canvas.toBlob(blob => {
            if (blob) resolve(blob);
            else reject(new Error('Could not render the data image'));
        }, 'image/png');
    });
}

async function copyDataAsImage(report) {
    if (!navigator.clipboard?.write || !window.ClipboardItem) {
        throw new Error('Image clipboard is not supported in this browser');
    }
    const imageBlob = await createDataImageBlob(report);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': imageBlob })]);
}

function createLinkVisualClone(container) {
    const isCard = container.classList.contains('link-card');
    const sourceTable = isCard ? null : container.closest('table');
    const sourceDetailsRow = !isCard ? container.nextElementSibling : null;
    const includeDetails = sourceDetailsRow && !sourceDetailsRow.classList.contains('hidden');
    const sourceWidth = isCard
        ? container.getBoundingClientRect().width
        : sourceTable.getBoundingClientRect().width;
    const width = isCard
        ? sourceWidth || Math.max(280, Math.min(window.innerWidth - 32, 420))
        : Math.min(Math.max(sourceWidth, 960), 1200);
    const wrapper = document.createElement('div');
    wrapper.setAttribute('aria-hidden', 'true');
    Object.assign(wrapper.style, {
        position: 'fixed',
        left: '-10000px',
        top: '0',
        width: `${width}px`,
        zIndex: '-1',
        pointerEvents: 'none',
    });

    let target;
    if (isCard) {
        target = container.cloneNode(true);
        target.querySelectorAll('.card-share-actions').forEach(element => element.remove());
        Object.assign(target.style, {
            animation: 'none',
            transition: 'none',
            opacity: '1',
            transform: 'none',
        });
        wrapper.appendChild(target);
    } else {
        target = sourceTable.cloneNode(false);
        const head = sourceTable.querySelector('thead')?.cloneNode(true);
        head?.querySelectorAll('th:last-child').forEach(element => element.remove());
        const body = document.createElement('tbody');
        const row = container.cloneNode(true);
        row.querySelectorAll('.td-expand button, .td-copy').forEach(element => element.remove());
        body.appendChild(row);
        if (includeDetails) {
            const detailsRow = sourceDetailsRow.cloneNode(true);
            const detailsCell = detailsRow.firstElementChild;
            if (detailsCell) detailsCell.colSpan = head?.querySelectorAll('th').length || detailsCell.colSpan;
            body.appendChild(detailsRow);
        }
        if (head) target.appendChild(head);
        target.appendChild(body);
        target.style.width = `${width}px`;
        wrapper.appendChild(target);
    }

    document.body.appendChild(wrapper);
    const sourcePlans = [
        ...container.querySelectorAll('.ota-plan'),
        ...(includeDetails ? sourceDetailsRow.querySelectorAll('.ota-plan') : []),
    ];
    const clonedPlans = [...target.querySelectorAll('.ota-plan')];
    clonedPlans.forEach((plan, index) => {
        const fields = sourcePlans[index] ? getFrequencyPlanSummary(sourcePlans[index]) : [];
        if (!fields.length) {
            plan.remove();
            return;
        }

        const summary = plan.querySelector('summary');
        if (!summary) return;
        const icon = summary.querySelector('i')?.cloneNode(true);
        summary.replaceChildren(...(icon ? [icon, document.createTextNode(' Frequency plan')] : ['Frequency plan']));
        plan.open = true;
        const body = document.createElement('div');
        body.className = 'ota-plan-body';
        fields.forEach(([label, value]) => {
            const field = document.createElement('div');
            field.className = 'ota-current';
            field.append(`${label}: `);
            const strong = document.createElement('strong');
            strong.textContent = value;
            field.appendChild(strong);
            body.appendChild(field);
        });
        plan.querySelector('.ota-plan-body')?.replaceWith(body);
    });

    return { wrapper, target };
}

async function createLinkImageBlob(target) {
    if (typeof window.html2canvas !== 'function') {
        throw new Error('The image renderer is unavailable. Check your internet connection and try again.');
    }
    const width = Math.ceil(target.getBoundingClientRect().width);
    const scale = Math.min(2, 1600 / Math.max(width, 1));
    const background = getComputedStyle(target).backgroundColor;
    const canvas = await window.html2canvas(target, {
        backgroundColor: background === 'rgba(0, 0, 0, 0)' ? getComputedStyle(document.body).backgroundColor : background,
        scale,
        useCORS: true,
        logging: false,
        width: Math.ceil(target.scrollWidth),
        height: Math.ceil(target.scrollHeight),
    });
    if (canvas.height > 12000) {
        throw new Error('This link is too tall for one email-friendly image. Copy it as formatted text instead.');
    }
    return new Promise((resolve, reject) => {
        canvas.toBlob(blob => {
            if (blob) resolve(blob);
            else reject(new Error('Could not render the link image'));
        }, 'image/png');
    });
}

async function copyLinkAsImage(container) {
    if (!navigator.clipboard?.write || !window.ClipboardItem) {
        throw new Error('Image clipboard is not supported in this browser');
    }
    const { wrapper, target } = createLinkVisualClone(container);
    try {
        const imageBlob = await createLinkImageBlob(target);
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': imageBlob })]);
    } finally {
        wrapper.remove();
    }
}

function createCopyActionsMarkup(label) {
    return `<div class="card-share-actions" role="group" aria-label="Copy ${escapeGneText(label)}">
        <button type="button" class="card-share-btn" data-copy-data="text" title="Copy ${escapeGneText(label)} as formatted text" aria-label="Copy ${escapeGneText(label)} as formatted text"><i class="fas fa-copy" aria-hidden="true"></i><span>Formatted</span></button>
        <button type="button" class="card-share-btn" data-copy-data="image" title="Copy ${escapeGneText(label)} as an image" aria-label="Copy ${escapeGneText(label)} as an image"><i class="fas fa-image" aria-hidden="true"></i><span>Image</span></button>
    </div>`;
}

function attachCopyActions(container, getReport, successLabel) {
    container.querySelector('[data-copy-data="text"]').addEventListener('click', async event => {
        event.stopPropagation();
        try {
            const report = getReport();
            await copyFormattedData(report);
            showToast(`${successLabel} copied as text`, 'success');
        } catch (error) {
            showToast(`Could not copy ${successLabel.toLowerCase()} text: ${error.message}`, 'error');
        }
    });
    container.querySelector('[data-copy-data="image"]').addEventListener('click', async event => {
        event.stopPropagation();
        try {
            if (container.classList.contains('link-card') || container.classList.contains('link-table-row')) {
                await copyLinkAsImage(container);
            } else {
                await copyDataAsImage(getReport());
            }
            showToast(`${successLabel} image copied`, 'success');
        } catch (error) {
            showToast(`Could not copy ${successLabel.toLowerCase()} image: ${error.message}`, 'error');
        }
    });
}

function hasSoftwareUpgradePath(link) {
    const plan = link && link.otaPlan;
    if (!plan) return false;
    if ((plan.upgrades || []).some(group => (group.channels || []).length > 0)) return true;
    return (plan.layers || []).some(layer => (layer.channels || []).some(channel => channel.isUpgrade || channel.isAssociatedUpgrade));
}

function isLinkAtMaxCapacity(link) {
    if (!link || !window.BackhaulEng || !window.matchEquipmentName) return false;
    const vendor = link.vendor || 'Huawei';
    const model = window.matchEquipmentName(vendor, [link.srcEquip, link.skEquip]);
    const board = window.matchEquipmentName(vendor, [link.srcBoard, link.sinkBoard]);
    const currentCs = link.otaPlan?.current?.cs || link.srcRadio?.bw || link.skRadio?.bw;
    const currentMod = link.srcRadio?.mod || link.nokiaModulation || link.skRadio?.mod;
    
    if (!currentCs || !currentMod) return false;
    
    // Check if current CS is the maximum available in OTA plan
    const plan = link.otaPlan;
    if (!plan?.layers?.length) return false;
    
    const maxCs = Math.max(...plan.layers.map(layer => Number(layer.cs) || 0));
    const isMaxCs = Number(currentCs) >= maxCs;
    
    // Check if current modulation is the maximum supported
    const modOrder = window.BackhaulEng.modulationOrder(currentMod);
    const odu = vendor === 'Huawei' ? window.BackhaulEng.getOdu(vendor, model) : window.BackhaulEng.getRadio(vendor, model);
    const boardRec = vendor === 'Huawei' ? window.BackhaulEng.getBoard(vendor, board) : null;
    
    let maxModOrder = 0;
    if (boardRec?.modCeilings) {
        Object.values(boardRec.modCeilings).forEach(ceiling => {
            const order = window.BackhaulEng.modulationOrder(ceiling);
            if (order > maxModOrder) maxModOrder = order;
        });
    }
    if (odu?.modMax) {
        const order = window.BackhaulEng.modulationOrder(odu.modMax);
        if (order > maxModOrder) maxModOrder = order;
    }
    if (vendor === 'Nokia' && odu?.modulation?.max) {
        const order = window.BackhaulEng.modulationOrder(odu.modulation.max);
        if (order > maxModOrder) maxModOrder = order;
    }
    
    const isMaxMod = maxModOrder > 0 && modOrder >= maxModOrder;
    
    return isMaxCs && isMaxMod;
}

function getMaxCapacityInfo(link) {
    if (!link || !window.BackhaulEng || !window.matchEquipmentName) return null;
    const vendor = link.vendor || 'Huawei';
    const model = window.matchEquipmentName(vendor, [link.srcEquip, link.skEquip]);
    const board = window.matchEquipmentName(vendor, [link.srcBoard, link.sinkBoard]);
    const currentCs = link.otaPlan?.current?.cs || link.srcRadio?.bw || link.skRadio?.bw;
    const currentMod = link.srcRadio?.mod || link.nokiaModulation || link.skRadio?.mod;
    
    if (!currentCs || !currentMod) return null;
    
    const plan = link.otaPlan;
    const maxCs = plan?.layers?.length ? Math.max(...plan.layers.map(layer => Number(layer.cs) || 0)) : null;
    
    const modOrder = window.BackhaulEng.modulationOrder(currentMod);
    const odu = vendor === 'Huawei' ? window.BackhaulEng.getOdu(vendor, model) : window.BackhaulEng.getRadio(vendor, model);
    const boardRec = vendor === 'Huawei' ? window.BackhaulEng.getBoard(vendor, board) : null;
    
    let maxModOrder = 0;
    let maxModName = '';
    if (boardRec?.modCeilings) {
        Object.entries(boardRec.modCeilings).forEach(([mode, ceiling]) => {
            const order = window.BackhaulEng.modulationOrder(ceiling);
            if (order > maxModOrder) {
                maxModOrder = order;
                maxModName = ceiling;
            }
        });
    }
    if (odu?.modMax) {
        const order = window.BackhaulEng.modulationOrder(odu.modMax);
        if (order > maxModOrder) {
            maxModOrder = order;
            maxModName = odu.modMax;
        }
    }
    if (vendor === 'Nokia' && odu?.modulation?.max) {
        const order = window.BackhaulEng.modulationOrder(odu.modulation.max);
        if (order > maxModOrder) {
            maxModOrder = order;
            maxModName = odu.modulation.max;
        }
    }
    
    return {
        currentCs,
        maxCs,
        currentMod,
        maxMod: maxModName || 'unknown',
        isMaxCs: maxCs ? Number(currentCs) >= maxCs : false,
        isMaxMod: maxModOrder > 0 && modOrder >= maxModOrder,
    };
}

function createBackhaulUpgradeActionsMarkup(link, compact = false) {
    const hasSWPath = hasSoftwareUpgradePath(link);
    const atMax = isLinkAtMaxCapacity(link);
    const maxInfo = getMaxCapacityInfo(link);
    
    let softwareButton = '';
    if (hasSWPath) {
        if (atMax) {
            const tooltip = `Max CS (${maxInfo?.currentCs || 'unknown'} MHz) and Max Modulation (${maxInfo?.currentMod || 'unknown'}) reached. Hardware upgrade recommended.`;
            softwareButton = `<button type="button" class="backhaul-link-upgrade-btn backhaul-link-upgrade-sw backhaul-link-upgrade-disabled" data-backhaul-upgrade="software" disabled title="${tooltip}">${compact ? '<i class="fas fa-sliders"></i>' : 'SW upgrade <span class="backhaul-link-upgrade-mark" aria-hidden="true">&#9670;</span>'}</button>`;
        } else {
            softwareButton = `<button type="button" class="backhaul-link-upgrade-btn backhaul-link-upgrade-sw" data-backhaul-upgrade="software" title="Open the software upgrade planner for this link">${compact ? '<i class="fas fa-sliders"></i>' : 'SW upgrade <span class="backhaul-link-upgrade-mark" aria-hidden="true">&#9670;</span>'}</button>`;
        }
    }
    
    const hwLabel = compact ? '<i class="fas fa-screwdriver-wrench"></i>' : 'HW upgrade <span class="backhaul-link-upgrade-mark" aria-hidden="true">&#9670;</span>';
    return `<span class="backhaul-link-upgrade-actions" role="group" aria-label="Upgrade actions">${softwareButton}<button type="button" class="backhaul-link-upgrade-btn backhaul-link-upgrade-hw" data-backhaul-upgrade="hardware" title="Open the hardware upgrade planner for this link">${hwLabel}</button></span>`;
}

function attachBackhaulUpgradeActions(container, link) {
    container.querySelectorAll('[data-backhaul-upgrade]').forEach(button => {
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            if (typeof window.openBackhaulUpgradeForLink !== 'function') {
                showToast('The upgrade planner is not available.', 'error');
                return;
            }
            window.openBackhaulUpgradeForLink(link, button.dataset.backhaulUpgrade);
        });
    });
}

function renderCards(items) {
    const grid = cardGrid;
    grid.innerHTML = '';

    items.forEach(l => {
        const freqInfo = getFreqDisplay(l.freqKey);
        const freqBadge = `<span class="freq-badge ${freqInfo.cls}">${freqInfo.label}</span>`;
        const mismatchBadge = l.freqMismatch ? ' <span class="mismatch-icon" title="Freq mismatch!">⚠</span>' : '';
        const levelStr = l.level !== null ? l.level.toFixed(1) + ' Mbit/s' : (l.levelRaw || '—');
        const typeBadgeClass = l.type === 'PLA' ? 'pla' : 'port';
        const radioStr = l.srcRadio && l.srcRadio.mod ? `${l.srcRadio.e1||''}E1, ${l.srcRadio.bw||''}MHz, ${l.srcRadio.mod}` : (l.nokiaModulation ? `${l.srcRadio?.bw||''}MHz ${l.nokiaModulation}` : '—');
        const txStr = l.srcTx !== null && l.srcTx !== undefined ? l.srcTx.toFixed(1) + ' dBm' : '—';
        const rxStr = l.srcRx !== null && l.srcRx !== undefined ? l.srcRx.toFixed(1) + ' dBm' : '—';

        // Additional fields
        const srcEquip = l.srcEquip || '—';
        const skEquip = l.skEquip || '—';
        const srcStation = l.srcStation || '—';
        const skStation = l.skStation || '—';
        const srcFreqMHz = l.srcFreqMHz || '—';
        const skFreqMHz = l.skFreqMHz || '—';
        const srcFreqDisplay = renderFrequencyValue(srcFreqMHz, l.srcFreqPredicted);
        const skFreqDisplay = renderFrequencyValue(skFreqMHz, l.skFreqPredicted);
        const protection = l.protection || '1+0';
        const plaFields = l.vendor === 'Huawei' && l.type === 'PLA' ? `
                ${detailPair('Source PLA ID', l.srcPLAId, 'Sink PLA ID', l.skPLAId)}
                ${detailPair('Source PLA Type', l.srcPLAType, 'Sink PLA Type', l.skPLAType)}
            ` : '';

        // Determine High/Low based on frequencies
        const highLow = getHighLowInfo(srcFreqMHz, skFreqMHz);
        const srcIsHigh = highLow.srcIsHigh;
        const skIsHigh = highLow.skIsHigh;

        // Build station display with High/Low indicator
        const stationLabels = getStationLabels(srcStation, skStation, highLow);
        const srcStationText = stationLabels.sourceLabel;
        const skStationText = stationLabels.sinkLabel;
        const srcStationDisplay = srcIsHigh ?
            `<span class="station-high">${srcStationText}</span>` :
            (skIsHigh ? `<span class="station-low">${srcStationText}</span>` : srcStationText);
        const skStationDisplay = skIsHigh ?
            `<span class="station-high">${skStationText}</span>` :
            (srcIsHigh ? `<span class="station-low">${skStationText}</span>` : skStationText);

        // Congestion info
        let congestionHtml = '';
        if (l.congestion) {
            const noTraffic = isNoTrafficLink(l.congestion);
            const util = parseFloat(l.congestion.bwUtil);
            let utilClass = 'util-low';
            if (noTraffic) {
                utilClass = 'util-na';
            } else if (util >= 90) {
                utilClass = 'util-critical';
            } else if (util >= 80) {
                utilClass = 'util-high';
            } else if (util >= 70) {
                utilClass = 'util-mid';
            }

            const bwUtilStr = noTraffic && (l.congestion.bwUtil === 'NA' || l.congestion.bwUtil === 'N/A' || isNaN(util)) ? 'NA' : `${l.congestion.bwUtil}%`;
            const throughputStr = noTraffic && (l.congestion.bwKbps === 'NA' || l.congestion.bwKbps === 'N/A' || isNaN(parseFloat(l.congestion.bwKbps))) ? 'NA'
                : (hasAvailableValue(l.congestion.throughputMbps) ? `${l.congestion.throughputMbps} Mbps`
                    : (hasAvailableValue(l.congestion.bwKbps) ? `${l.congestion.bwKbps} kbps` : ''));
            const dropStr = noTraffic && (l.congestion.drop === 'NA' || l.congestion.drop === 'N/A' || isNaN(parseFloat(l.congestion.drop))) ? 'NA' : `${l.congestion.drop}%`;
            const rangStr = noTraffic ? (l.congestion.rang || 'No traffic recorded') : (l.congestion.rang || '—');

            congestionHtml = `
                ${hasAvailableValue(bwUtilStr) ? `<span class="${utilClass}"><i class="fas fa-arrow-up"></i> ${bwUtilStr}</span>` : ''}
                ${hasAvailableValue(throughputStr) ? `<span><i class="fas fa-tachometer-alt"></i> ${throughputStr}</span>` : ''}
                ${hasAvailableValue(dropStr) ? `<span><i class="fas fa-exclamation-circle"></i> ${dropStr}</span>` : ''}
                ${hasAvailableValue(rangStr) ? `<span class="${utilClass}">${rangStr}</span>` : ''}
            `;
        }

        const vendorName = l.vendor || 'Huawei';
        const vendorBadgeClass = vendorName === 'Nokia' ? 'vendor-nokia' : 'vendor-huawei';
        const card = document.createElement('div');
        card.className = 'link-card';
        card.innerHTML = `
            <div class="card-header">
                <span class="link-name">${l.linkName} <small class="vendor-badge ${vendorBadgeClass}">${vendorName}</small> ${mismatchBadge}${createBackhaulUpgradeActionsMarkup(l, true)}</span>
                ${freqBadge}
                ${createCopyActionsMarkup(`link ${l.linkName || ''}`)}
            </div>
            <div class="card-body">
                ${detailField('Wilaya', l.wilaya)}
                ${detailField('Protection', protection)}
                ${detailPair('Source NE', l.srcNE, 'Sink NE', l.sinkNE)}
                ${detailPair('Source Board', l.srcBoard, 'Sink Board', l.sinkBoard)}
                ${detailPair('Src Equip', srcEquip, 'Sink Equip', skEquip)}
                ${detailPair('Src Station', srcStationDisplay, 'Sink Station', skStationDisplay, true, true)}
                ${detailPair('Src Freq (MHz)', srcFreqDisplay, 'Sink Freq (MHz)', skFreqDisplay, true, true)}
                ${detailPair('Tx Power', txStr, 'Rx Power', rxStr)}
                ${plaFields}
                ${detailField('Level', levelStr, false, 'field-wide')}
            </div>
            ${renderOtaMismatch(l.otaMismatch)}
            ${renderOtaPlan(l.otaPlan)}
            <div class="card-footer">
                <span class="type-badge ${typeBadgeClass}"><i class="fas ${l.type === 'PLA' ? 'fa-link' : 'fa-plug'}"></i> ${l.type}</span>
                ${hasAvailableValue(l.plaId) ? `<span class="pla-id"><i class="fas fa-hashtag"></i> ${l.plaId}</span>` : ''}
                ${hasAvailableValue(radioStr) ? `<span class="radio-mode"><i class="fas fa-wave-square"></i> ${radioStr}</span>` : ''}
                ${l.congestion && congestionHtml.trim() ? `<div class="congestion-info">${congestionHtml}</div>` : ''}
            </div>
        `;
        attachCopyActions(card, () => getLinkDisplayReport(card, `Link: ${l.linkName || 'Microwave link'}`), 'Link data');
        attachBackhaulUpgradeActions(card, l);
        grid.appendChild(card);
    });
}

function hasAvailableValue(value) {
    if (value === null || value === undefined) return false;
    const normalized = String(value).replace(/<[^>]*>/g, '').trim().toLowerCase();
    return !['', '/', '\\', '-', '—', '–', 'n/a', 'na', 'none', 'null', 'undefined'].includes(normalized);
}

function detailField(label, value, valueIsHtml = false, extraClass = '', valueClass = '') {
    if (!hasAvailableValue(value)) return '';
    return `<div class="field ${extraClass}"><span class="label">${label}</span><span class="value ${valueClass}">${valueIsHtml ? value : value}</span></div>`;
}

function renderFrequencyValue(value, predicted, tableMode = false) {
    const safeValue = escapeGneText(value);
    if (!predicted) return safeValue;
    const tableClass = tableMode ? ' table-prediction' : '';
    return `<span class="frequency-predicted${tableClass}" data-predicted="true" title="Predicted frequency; not found in the MLR.">${safeValue}</span>`;
}

function detailPair(firstLabel, firstValue, secondLabel, secondValue, firstIsHtml = false, secondIsHtml = false) {
    const first = detailField(firstLabel, firstValue, firstIsHtml, 'source-field');
    const second = detailField(secondLabel, secondValue, secondIsHtml, 'sink-field');
    if (!first && !second) return '';
    return `<div class="field-pair">${first}${second}</div>`;
}

function buildTableDetailsHtml(l, radioStr, txStr, rxStr, srcFreqMHz, skFreqMHz) {
    const srcStation = l.srcStation || '—';
    const skStation = l.skStation || '—';
    const highLow = getHighLowInfo(srcFreqMHz, skFreqMHz);
    const stationLabels = getStationLabels(srcStation, skStation, highLow);
    const plaDetails = [detailField('PLA ID:', l.plaId), detailField('Source PLA ID:', l.srcPLAId), detailField('Sink PLA ID:', l.skPLAId), detailField('Source PLA Type:', l.srcPLAType), detailField('Sink PLA Type:', l.skPLAType)].join('');
    return `<div class="table-details-inner"><div class="table-details-endpoints"><section class="table-endpoint"><h4>Source</h4><div class="table-details-grid">${detailField('NE:', l.srcNE)}${detailField('Board:', l.srcBoard)}${detailField('Station:', stationLabels.sourceLabel)}${detailField('Frequency (MHz):', renderFrequencyValue(srcFreqMHz, l.srcFreqPredicted, true), true)}${detailField('Equipment:', l.srcEquip)}${detailField('Tx Power:', txStr)}</div></section><section class="table-endpoint"><h4>Sink</h4><div class="table-details-grid">${detailField('NE:', l.sinkNE)}${detailField('Board:', l.sinkBoard)}${detailField('Station:', stationLabels.sinkLabel)}${detailField('Frequency (MHz):', renderFrequencyValue(skFreqMHz, l.skFreqPredicted, true), true)}${detailField('Equipment:', l.skEquip)}${detailField('Rx Power:', rxStr)}</div></section></div><div class="table-details-grid table-details-extra">${detailField('Radio Mode:', radioStr)}${plaDetails}</div>${renderOtaMismatch(l.otaMismatch)}${renderOtaPlan(l.otaPlan)}</div>`;
}

function renderTable(items) {
    const body = linksTableBody || document.querySelector('#linksTable tbody');
    if (!body) {
        console.error('Link table body is missing from the page');
        return;
    }
    if (tableWrap) tableWrap.classList.remove('hidden');
    cardGrid.classList.add('hidden');
    if (window.bootstrap && window.bootstrap.Tooltip) {
        body.querySelectorAll('[data-bs-toggle="tooltip"]').forEach(element => {
            window.bootstrap.Tooltip.getInstance(element)?.dispose();
        });
    }
    body.innerHTML = '';

    items.forEach(l => {
        const freqInfo = getFreqDisplay(l.freqKey);
        const interferenceReasons = [
            l.freqMismatch ? 'Frequency mismatch' : '',
            l.otaMismatch ? `Channel spacing mismatch (MLR ${l.otaMismatch.mlrCs} MHz, OTA ${l.otaMismatch.otaCs == null ? 'not found' : `${l.otaMismatch.otaCs} MHz`})` : ''
        ].filter(Boolean);
        const frequencyNotes = [
            ...interferenceReasons,
            l.srcFreqPredicted ? 'Source frequency is predicted; not found in the MLR' : '',
            l.skFreqPredicted ? 'Sink frequency is predicted; not found in the MLR' : ''
        ].filter(Boolean);
        const frequencyClass = interferenceReasons.length ? 'has-interference' : '';
        const frequencyTitle = frequencyNotes.length
            ? frequencyNotes.join('; ')
            : 'No frequency or channel-spacing mismatch flagged';
        const radio = l.srcRadio && l.srcRadio.mod
            ? `${l.srcRadio.e1 || ''}E1, ${l.srcRadio.bw || ''}MHz, ${l.srcRadio.mod}`
            : (l.nokiaModulation ? `${l.srcRadio?.bw || ''}MHz ${l.nokiaModulation}` : '\u2014');
        const tx = l.srcTx != null ? `${Number(l.srcTx).toFixed(1)} dBm` : '\u2014';
        const rx = l.srcRx != null ? `${Number(l.srcRx).toFixed(1)} dBm` : '\u2014';
        const srcFreq = l.srcFreqMHz || '\u2014';
        const sinkFreq = l.skFreqMHz || '\u2014';
        const capacity = l.level != null ? `${Number(l.level).toFixed(1)} Mbit/s` : (l.levelRaw || '\u2014');
        const congestion = l.congestion || null;
        const noTraffic = congestion ? isNoTrafficLink(congestion) : false;
        const util = congestion ? (noTraffic ? 'NA' : `${congestion.bwUtil ?? '\u2014'}%`) : '\u2014';
        const utilClass = congestion ? (noTraffic ? 'util-na' : getGneUtilizationClass(congestion.bwUtil)) : '';
        const drop = congestion ? (noTraffic ? 'NA' : `${congestion.drop ?? '\u2014'}%`) : '\u2014';
        const rang = congestion ? (noTraffic ? (congestion.rang || 'No traffic') : (congestion.rang || '\u2014')) : '\u2014';
        const row = document.createElement('tr');
        row.className = 'link-table-row';
        row.innerHTML = `<td class="td-expand"><button type="button" class="table-expand-btn" title="Show link details" aria-expanded="false"><i class="fas fa-chevron-right"></i></button></td>
            <td class="td-link-name"><div class="link-name-cell"><strong>${escapeGneText(l.linkName || '')}</strong></div></td>
            <td><span class="vendor-badge ${l.vendor === 'Nokia' ? 'vendor-nokia' : 'vendor-huawei'}">${escapeGneText(l.vendor || 'Huawei')}</span></td>
            <td>${escapeGneText(l.wilaya || '')}</td>
            <td><span class="freq-badge ${freqInfo.cls}">${escapeGneText(freqInfo.label)}</span></td>
            <td class="td-frequency ${frequencyClass}" title="${escapeGneText(frequencyTitle)}" data-bs-toggle="tooltip" data-bs-title="${escapeGneText(frequencyTitle)}" data-bs-placement="top"><small>${renderFrequencyValue(srcFreq, l.srcFreqPredicted, true)} / ${renderFrequencyValue(sinkFreq, l.skFreqPredicted, true)}</small></td>
            <td><span class="prot-badge">${escapeGneText(l.protection || '1+0')}</span></td>
            <td><span class="type-badge ${l.type === 'PLA' ? 'pla' : 'port'}">${escapeGneText(l.type || '')}</span></td>
            <td>${escapeGneText(capacity)}</td>
            <td class="td-power"><span class="power-reading">Tx: ${escapeGneText(tx)}</span><span class="power-reading rx-power ${l.srcRx == null ? 'rsl-na' : getGneRslClass(l.srcRx, l.srcRx)}">Rx: ${escapeGneText(rx)}</span></td>
            <td class="td-radio">${escapeGneText(radio)}</td>
            <td><span class="${utilClass}">${escapeGneText(util)}</span></td>
            <td>${escapeGneText(drop)}</td>
            <td>${escapeGneText(rang)}</td>
            <td class="td-backhaul">${createBackhaulUpgradeActionsMarkup(l, true)}</td>
            <td class="td-copy">${createCopyActionsMarkup(`link ${l.linkName || ''}`)}</td>`;
        const details = document.createElement('tr');
        details.className = 'table-details-row hidden';
        details.innerHTML = '<td colspan="16"></td>';
        attachCopyActions(row, () => getLinkDisplayReport(row, `Link: ${l.linkName || 'Microwave link'}`), 'Link data');
        attachBackhaulUpgradeActions(row, l);
        row.querySelector('.table-expand-btn').addEventListener('click', event => {
            const button = event.currentTarget;
            const expanded = !details.classList.contains('hidden');
            if (!expanded && !details.dataset.rendered) {
                try {
                    details.firstElementChild.innerHTML = buildTableDetailsHtml(l, radio, tx, rx, srcFreq, sinkFreq);
                } catch (error) {
                    console.error('Could not render expanded link details', error);
                    details.firstElementChild.textContent = 'Additional link details are unavailable.';
                }
                details.dataset.rendered = 'true';
            }
            details.classList.toggle('hidden', expanded);
            button.classList.toggle('expanded', !expanded);
            button.setAttribute('aria-expanded', String(!expanded));
        });
        body.appendChild(row);
        body.appendChild(details);
        if (window.bootstrap && window.bootstrap.Tooltip) {
            window.bootstrap.Tooltip.getOrCreateInstance(row.querySelector('.td-frequency'), { container: 'body' });
        }
    });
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
//  GNE PATH EXPLORER
// ============================================================
const gneFilterFields = [
    ['vendor', 'gneFilterVendor', 'All vendors'],
    ['wilaya', 'gneFilterWilaya', 'All wilayas'],
    ['sitesFO', 'gneFilterSitesFO', 'All FO sites'],
    ['typeFO', 'gneFilterFO', 'All FO types'],
    ['protection', 'gneFilterProtection', 'All protection'],
    ['mw', 'gneFilterMW', 'All MW types'],
    ['remarks', 'gneFilterRemarks', 'All remarks'],
    ['routeur', 'gneFilterRouter', 'All router status'],
];

function escapeGneText(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
}

function updateGneWorkbookControls() {
    const workbookLoaded = gneExplorerState.gnes.length > 0;
    $('gneWorkbookRequirement').classList.toggle('hidden', workbookLoaded);
    gneSiteSearch.disabled = !workbookLoaded;
    gneSiteSelect.disabled = !workbookLoaded || gneExplorerState.sites.length === 0;
    gneSearch.disabled = !workbookLoaded;
    gneSelect.disabled = !workbookLoaded;
    gneSiteFacetFields.forEach(([, id]) => { $(id).disabled = !workbookLoaded; });
    gneFilterFields.forEach(([, id]) => { $(id).disabled = !workbookLoaded; });
    $('gneResetFilters').disabled = !workbookLoaded;
}

function extractGneCodes(value) {
    const text = String(value || '').toUpperCase();
    const fullCodes = [...text.matchAll(/(?:^|[^A-Z0-9])([A-Z]\d{2}[STX]\d{3,4}[A-Z]?)(?!\d)/g)].map(match => match[1]);
    const prefix = text.match(/(?:^|[^A-Z0-9])([A-Z]\d{2})[STX]\d{3,4}/)?.[1];
    const shortCodes = prefix ? [...text.matchAll(/(?:^|[^A-Z0-9])([STX]\d{3,4})(?!\d)/g)].map(match => prefix + match[1]) : [];
    const codes = [...new Set([...fullCodes, ...shortCodes].map(code => code.endsWith('R') ? code.slice(0, -1) : code))];
    if (codes.length) return codes;
    const name = text.replace(/[^A-Z0-9]+/g, '');
    return name && !['NONE', 'NULL', 'NA', 'NAN'].includes(name) ? [`NAME:${name}`] : [];
}

function getGneLinkInventory() {
    return mergedData.length ? mergedData : allData;
}

function switchAnalyzerView(view) {
    const tabs = [
        { id: 'overview', panel: overviewSection, button: overviewTab },
        { id: 'analysis', panel: analysisView, button: analysisTab },
        { id: 'gne', panel: gneExplorer, button: gneTab },
        { id: 'backhaul', panel: $('backhaulWorkspace'), button: backhaulTab },
        { id: 'uploads', panel: uploadSection, button: uploadsTab }
    ];
    const selected = tabs.some(tab => tab.id === view) ? view : 'overview';
    tabs.forEach(tab => {
        const active = tab.id === selected;
        tab.panel.classList.toggle('hidden', !active);
        tab.button.classList.toggle('active', active);
        tab.button.setAttribute('aria-selected', String(active));
        tab.button.tabIndex = active ? 0 : -1;
    });
    if (selected === 'overview') {
        requestAnimationFrame(() => {
            chartInstance?.resize();
            congestionChartInstance?.resize();
            wilayaChartInstance?.resize();
        });
    }
}

function refreshGneSiteOptions() {
    if (!gneSiteSelect) return;
    const sites = new Map();
    allData.forEach(link => {
        [link.srcNE, link.sinkNE].forEach(endpoint => {
            const codes = extractGneCodes(endpoint);
            codes.forEach(code => {
                if (!sites.has(code)) {
                    sites.set(code, {
                        code, name: String(endpoint || ''), regions: new Set(), wilayas: new Set(),
                        vendors: new Set(), frequencies: new Set(), types: new Set(),
                        protections: new Set(), links: new Set(),
                    });
                }
                const site = sites.get(code);
                const region = getLinkRegion(link.linkName || code);
                const frequency = String(link.freqKey || link.freq || '').trim();
                const type = String(link.type || '').trim();
                const protection = String(link.protection || link.nokiaConfig || '').trim();
                if (region && region !== 'Unknown') site.regions.add(region);
                if (link.wilaya && link.wilaya !== '—') site.wilayas.add(String(link.wilaya).trim());
                site.vendors.add(String(link.vendor || 'Huawei').trim());
                if (frequency && frequency !== '—') site.frequencies.add(frequency);
                if (type && type !== '—') site.types.add(type);
                if (protection && protection !== '—') site.protections.add(protection);
                if (link.linkName) site.links.add(link.linkName);
            });
        });
    });
    gneExplorerState.sites = [...sites.values()].map(site => ({
        ...site,
        regions: [...site.regions], wilayas: [...site.wilayas], vendors: [...site.vendors],
        frequencies: [...site.frequencies], types: [...site.types], protections: [...site.protections],
        linkCount: site.links.size,
    })).sort((first, second) => first.code.localeCompare(second.code));
    const current = gneExplorerState.siteCode || gneSiteSelect.value;
    gneSiteSelect.innerHTML = '<option value="">Select a source site</option>' +
        gneExplorerState.sites.map(site => {
            const label = site.code.startsWith('NAME:') ? site.name : site.code;
            return `<option value="${escapeGneText(site.code)}"${site.code === current ? ' selected' : ''}>${escapeGneText(label)} · ${escapeGneText(site.name)}</option>`;
        }).join('');
    gneSiteSelect.disabled = !gneExplorerState.gnes.length || gneExplorerState.sites.length === 0;
    gneSiteFacetFields.forEach(([key, id, placeholder]) => {
        const select = $(id);
        const selected = select.value;
        const values = [...new Set(gneExplorerState.sites.flatMap(site => site[key]))].sort((first, second) => first.localeCompare(second));
        select.innerHTML = `<option value="">${placeholder}</option>` + values
            .map(value => `<option value="${escapeGneText(value)}">${escapeGneText(value)}</option>`).join('');
        if (values.includes(selected)) select.value = selected;
    });
    renderGneSiteOptions();
    updateGneWorkbookControls();
}

function getFilteredGneSites() {
    const queryTerms = gneSiteSearch.value.toLowerCase().match(/[a-z0-9]+/g) || [];
    return gneExplorerState.sites.filter(site => {
        const searchable = [site.code, site.name, ...site.regions, ...site.wilayas, ...site.vendors, ...site.frequencies, ...site.types, ...site.protections].join(' ').toLowerCase();
        if (!queryTerms.every(term => searchable.includes(term))) return false;
        return gneSiteFacetFields.every(([key, id]) => !$(id).value || site[key].some(value => value.toLowerCase() === $(id).value.toLowerCase()));
    });
}

function renderGneSiteOptions() {
    if (!gneSiteOptions) return;
    
    // Check if GNE file is uploaded
    if (!gneExplorerState.gnes.length) {
        gneSiteOptions.innerHTML = '<div class="gne-site-empty"><i class="fas fa-exclamation-circle"></i> Upload a GNE workbook first to search and select sites</div>';
        $('gneSiteCount').textContent = 'Load a GNE workbook to browse sites';
        gneSiteSearch.disabled = true;
        return;
    }
    
    gneSiteSearch.disabled = false;
    
    const sites = getFilteredGneSites();
    const visibleSites = sites.slice(0, 100);
    $('gneSiteCount').textContent = sites.length > visibleSites.length
        ? `${sites.length.toLocaleString()} sites · showing first ${visibleSites.length}`
        : `${sites.length.toLocaleString()} matching site${sites.length === 1 ? '' : 's'}`;
    if (!visibleSites.length) {
        gneSiteOptions.innerHTML = '<div class="gne-site-empty">No sites match these search terms and filters.</div>';
        return;
    }
    gneSiteOptions.innerHTML = visibleSites.map(site => {
        const details = [...site.regions, ...site.wilayas, ...site.vendors, ...site.frequencies.map(frequency => `${frequency} GHz`)].join(' · ');
        const label = site.code.startsWith('NAME:') ? site.name : site.code;
        const subtitle = site.code.startsWith('NAME:') ? 'Nokia endpoint · no site code' : (site.name || 'Site name unavailable');
        return `<button type="button" class="gne-site-result${site.code === gneExplorerState.siteCode ? ' selected' : ''}" role="option" aria-selected="${site.code === gneExplorerState.siteCode}" data-site-code="${escapeGneText(site.code)}"><span class="gne-site-result-main"><strong>${escapeGneText(label)}</strong><small>${escapeGneText(subtitle)}</small></span><span class="gne-site-result-meta"><b>${site.linkCount} links</b><span>${escapeGneText(details || 'No site metadata')}</span></span></button>`;
    }).join('');
    
    // Show message to select a site if sites are displayed but none selected
    if (visibleSites.length > 0 && !gneExplorerState.siteCode) {
        $('gneRouteSummary').textContent = 'Choose a source site to trace routes';
    }
}

function selectGneSourceSite(siteCode) {
    const site = gneExplorerState.sites.find(item => item.code === siteCode);
    if (!site) return;
    gneExplorerState.siteCode = siteCode;
    gneExplorerState.expandedParallelHops.clear();
    gneSiteSelect.value = siteCode;
    gneLinkDetail.classList.add('hidden');
    $('gneSelect').value = '';
    renderGneSiteOptions();
    fetchGneRoutes(siteCode);
}

function clearGneSourceSite() {
    gneExplorerState.siteCode = '';
    gneExplorerState.routes = [];
    gneExplorerState.expandedParallelHops.clear();
    gneSiteSelect.value = '';
    gneSiteSearch.value = '';
    gneSiteFacetFields.forEach(([, id]) => { $(id).value = ''; });
    gneFilterFields.forEach(([, id]) => { $(id).value = ''; });
    $('gneSearch').value = '';
    gneLinkDetail.classList.add('hidden');
    $('gneResultsTitle').textContent = 'Choose a source site';
    if (gneExplorerState.gnes.length) {
        $('gneRouteSummary').textContent = 'Choose a source site to trace routes';
    } else {
        $('gneRouteSummary').textContent = 'Upload a GNE workbook and link inventory';
    }
    $('gneSelect').value = '';
    renderGneSiteOptions();
    renderGneRoutes();
}

function populateGneInventoryFilters() {
    gneFilterFields.forEach(([key, id, placeholder]) => {
        const select = $(id);
        if (!select) return;
        const selected = select.value;
        const normalizedValues = new Map();
        gneExplorerState.gnes.forEach(gne => {
            const value = String(gne[key] || '').trim();
            if (value && !normalizedValues.has(value.toLowerCase())) normalizedValues.set(value.toLowerCase(), value);
        });
        const values = [...normalizedValues.values()].sort((first, second) => first.localeCompare(second));
        select.innerHTML = `<option value="">${placeholder}</option>` + values
            .map(value => `<option value="${escapeGneText(value)}">${escapeGneText(value)}</option>`).join('');
        if (values.includes(selected)) select.value = selected;
    });
    updateGneWorkbookControls();
}

function uploadGneWorkbook(file, persist = true) {
    if (!file) return;
    const status = $('gneUploadStatus');
    status.textContent = 'Reading GNE inventory...';
    if (persist) showUploadLoading('Uploading GNE workbook…');
    const formData = new FormData();
    formData.append('file', file);
    return fetch('/upload_gne', { method: 'POST', body: formData })
        .then(response => response.json().then(data => {
            if (!response.ok || data.error) throw new Error(data.error || 'GNE upload failed');
            if (!Array.isArray(data) || data.length === 0) {
                throw new Error('The workbook contains no in-service GNE records');
            }
            return data;
        }))
        .then(gnes => {
            gneExplorerState.gnes = gnes;
            gneExplorerState.routeSession = '';
            gneExplorerState.inventoryVersion += 1;
            gneExplorerState.routeSessionPromise = null;
            gneExplorerState.fileName = file.name;
            if (persist) persistUploadedFile('gne', file);
            else markFileRestored(persist);
            $('gneTabCount').textContent = `${gnes.length.toLocaleString()} GNEs`;
            status.textContent = `${file.name} · ${gnes.length.toLocaleString()} in-service GNEs`;
            const gneUploadLabel = $('gneUploadLabel');
            if (gneUploadLabel) gneUploadLabel.textContent = `GNE loaded — ${gnes.length.toLocaleString()} GNEs`;
            populateGneInventoryFilters();
            refreshGneSiteOptions();
            renderGneRoutes();
            if (gneExplorerState.siteCode) fetchGneRoutes(gneExplorerState.siteCode);
        })
        .catch(error => {
            status.textContent = 'Workbook could not be loaded';
            showToast('GNE upload error: ' + error.message, 'error');
        })
        .finally(() => { if (persist) hideUploadLoading(); });
}

function fetchGneRoutes(siteCode) {
    const inventory = getGneLinkInventory();
    gneExplorerState.siteCode = siteCode;
    gneExplorerState.links = inventory;
    $('gneResultsTitle').textContent = `${siteCode} routes`;
    if (!gneExplorerState.gnes.length) {
        $('gneRouteSummary').textContent = 'Upload a GNE workbook to search reachable routes';
        renderGneRoutes();
        return;
    }
    if (!inventory.length) {
        $('gneRouteSummary').textContent = 'No microwave link inventory is available';
        renderGneRoutes();
        return;
    }
    $('gneRouteSummary').textContent = 'Finding routes…';
    if (!gneExplorerState.routeSessionPromise) {
        const links = inventory.map(link => ({
            linkName: link.linkName, srcNE: link.srcNE, sinkNE: link.sinkNE,
            srcRx: link.srcRx, skRx: link.skRx, freqKey: link.freqKey,
            vendor: link.vendor, protection: link.protection || link.nokiaConfig,
            congestion: link.congestion ? { bwUtil: link.congestion.bwUtil, isDefault: link.congestion.isDefault } : null,
        }));
        const pendingSessionPromise = fetch('/route_session', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ links, gnes: gneExplorerState.gnes }),
        }).then(response => response.json().then(data => {
            if (!response.ok || data.error) throw new Error(data.error || 'Could not prepare route data');
            gneExplorerState.routeSession = data.routeSession;
            return data.routeSession;
        })).catch(error => { gneExplorerState.routeSessionPromise = null; throw error; });
        gneExplorerState.routeSessionPromise = pendingSessionPromise;
    }
    gneExplorerState.routeSessionPromise.then(routeSession => fetch('/gne_paths', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteCode, routeSession }),
    })
        .then(response => response.json().then(data => {
            if (!response.ok || data.error) throw new Error(data.error || 'Route search failed');
            return data;
        }))
        .then(routes => {
            if (gneExplorerState.siteCode !== siteCode) return;
            gneExplorerState.routes = routes;
            $('gneSearch').value = '';
            $('gneSelect').value = '';
            renderGneRoutes();
        })
        .catch(error => {
            showToast('GNE route error: ' + error.message, 'error');
        }));
}

function getFilteredGneRoutes() {
    const query = $('gneSearch').value.trim().toLowerCase();
    return gneExplorerState.routes.filter(route => {
        const gne = route.gne;
        if (query && ![gne.codeSite, gne.siteName, gne.wilaya, gne.vendor].some(value => String(value || '').toLowerCase().includes(query))) return false;
        return gneFilterFields.every(([key, id]) => !$(id).value || String(gne[key] || '').toLowerCase() === $(id).value.toLowerCase());
    });
}

function renderGneRoutes() {
    const routes = getFilteredGneRoutes();
    const selectedCode = $('gneSelect').value;
    const available = routes.map(route => route.gne);
    $('gneSelect').innerHTML = '<option value="">All reachable GNEs</option>' + available
        .map(gne => `<option value="${escapeGneText(gne.codeSite)}">${escapeGneText(gne.codeSite)} · ${escapeGneText(gne.siteName || 'Unnamed GNE')} · ${escapeGneText(gne.wilaya)}</option>`).join('');
    if (available.some(gne => gne.codeSite === selectedCode)) $('gneSelect').value = selectedCode;
    const visibleRoutes = selectedCode ? routes.filter(route => route.gne.codeSite === selectedCode) : routes;
    const summary = `${routes.length.toLocaleString()} reachable GNE${routes.length === 1 ? '' : 's'} · ${visibleRoutes.length.toLocaleString()} route${visibleRoutes.length === 1 ? '' : 's'} shown`;
    $('gneRouteSummary').textContent = summary;
    $('gneRouteExport').classList.toggle('hidden', !visibleRoutes.length);
    $('gneTabCount').textContent = gneExplorerState.gnes.length ? `${routes.length.toLocaleString()} reachable` : 'Not loaded';
    renderGneMap(visibleRoutes);
    renderGneRouteList(visibleRoutes);
}

function getGneUtilizationClass(value) {
    const utilization = Number.parseFloat(value);
    if (!Number.isFinite(utilization) || value === null || value === '') return 'util-na';
    if (utilization >= 90) return 'util-critical';
    if (utilization >= 80) return 'util-high';
    if (utilization >= 70) return 'util-mid';
    return 'util-low';
}

function parseGneRsl(value) {
    if (value === null || value === undefined || String(value).trim() === '') return null;
    const reading = Number(value);
    return Number.isFinite(reading) ? reading : null;
}

function getGneRslClass(sourceRsl, targetRsl) {
    const readings = [sourceRsl, targetRsl].map(parseGneRsl).filter(reading => reading !== null);
    if (!readings.length) return 'rsl-na';
    const weakestReading = Math.min(...readings);
    if (weakestReading >= -40) return 'rsl-excellent';
    if (weakestReading >= -50) return 'rsl-good';
    if (weakestReading >= -60) return 'rsl-fair';
    if (weakestReading >= -70) return 'rsl-weak';
    return 'rsl-poor';
}

function renderGneMap(routes) {
    const empty = $('gneEmpty');
    if (!routes.length) {
        gneMap.innerHTML = '';
        gneMap.classList.add('hidden');
        empty.classList.remove('hidden');
        empty.querySelector('strong').textContent = gneExplorerState.siteCode ? 'No matching routes' : 'No routes to display';
        empty.querySelector('span').textContent = gneExplorerState.siteCode
            ? 'Try another GNE filter or choose a different source site.'
            : gneExplorerState.gnes.length
                ? 'Select a source site to discover reachable GNEs.'
                : 'Upload the required GNE workbook before searching routes.';
        return;
    }
    const maxHops = Math.max(...routes.map(route => route.hops), 1);
    const allCircuits = routes.flatMap(route => route.links.flatMap(edge => edge.parallelLinks?.length ? edge.parallelLinks : [edge]));
    const maxParallelCount = Math.max(1, ...routes.flatMap(route => route.links.map((edge, edgeIndex) => {
        const count = edge.parallelLinks?.length || 1;
        if (count <= 1) return 1;
        return gneExplorerState.expandedParallelHops.has(`${route.gne.codeSite}:${edgeIndex}`) ? count + 1 : 1;
    })));
    const longestLinkName = Math.max(0, ...allCircuits.map(circuit => String(circuit.linkName || '').length));
    const longestRslLabel = Math.max(0, ...allCircuits.map(circuit => {
        const sourceReading = parseGneRsl(circuit.rslSource);
        const targetReading = parseGneRsl(circuit.rslTarget);
        const source = sourceReading === null ? 'N/A' : sourceReading.toFixed(1);
        const target = targetReading === null ? 'N/A' : targetReading.toFixed(1);
        return `RSL ${source}/${target} dBm`.length;
    }));
    const longestParallelSummary = Math.max(0, ...routes.flatMap(route => route.links.map(edge => {
        const circuits = edge.parallelLinks || [];
        return circuits.length > 1
            ? circuits.map(circuit => `${getFreqDisplay(circuit.freqKey).label} BW ${circuit.bwUtil == null ? 'NA' : `${circuit.bwUtil}%`}`).join(' | ').length
            : 0;
    })));
    const segmentWidth = Math.max(220, longestLinkName * 5.8 + 32, longestRslLabel * 5.5 + 32, longestParallelSummary * 5.4 + 32);
    const width = Math.max(1000, 230 + maxHops * segmentWidth);
    const cardStride = 66;
    const stackHeight = maxParallelCount * cardStride;
    const topPadding = stackHeight + 14;
    const rowHeight = stackHeight + 102;
    const height = Math.max(180, topPadding + routes.length * rowHeight);
    const startX = 104;
    const endX = width - 120;
    const step = (endX - startX) / maxHops;
    const markup = [];
    routes.forEach((route, routeIndex) => {
        const y = topPadding + 10 + routeIndex * rowHeight;
        const highlight = route.isShortest ? ' shortest' : (route.isLeastUtilized ? ' least-used' : '');
        const nodes = [route.links[0]?.source, ...route.links.map(edge => edge.target)];
        markup.push(`<g class="gne-map-route${highlight}">`);
        markup.push(`<text class="route-destination" x="${width - 12}" y="${y + 4}" text-anchor="end">${escapeGneText(route.gne.codeSite)}</text>`);
        route.links.forEach((edge, edgeIndex) => {
            const x1 = startX + step * edgeIndex;
            const x2 = startX + step * (edgeIndex + 1);
            const circuits = edge.parallelLinks?.length ? edge.parallelLinks : [edge];
            const backboneTone = getGneUtilizationClass(edge.bwUtil);
            markup.push(`<line class="gne-map-backbone ${backboneTone}" x1="${x1}" y1="${y}" x2="${x2}" y2="${y}"/>`);
            const parallelKey = `${route.gne.codeSite}:${edgeIndex}`;
            const expanded = circuits.length > 1 && gneExplorerState.expandedParallelHops.has(parallelKey);
            if (circuits.length > 1 && !expanded) {
                const performance = circuits.map(circuit => {
                    const frequency = getFreqDisplay(circuit.freqKey).label;
                    const utilization = circuit.bwUtil == null || circuit.bwUtil === '' ? 'NA' : `${circuit.bwUtil}%`;
                    return `${frequency} BW ${utilization}`;
                }).join(' | ');
                const circuitDetails = circuits.map(circuit => {
                    const sourceReading = parseGneRsl(circuit.rslSource);
                    const targetReading = parseGneRsl(circuit.rslTarget);
                    const source = sourceReading === null ? 'N/A' : sourceReading.toFixed(1);
                    const target = targetReading === null ? 'N/A' : targetReading.toFixed(1);
                    return `${circuit.linkName} (${getFreqDisplay(circuit.freqKey).label}, ${circuit.protection || 'config N/A'}, BW ${circuit.bwUtil ?? 'N/A'}, RSL ${source}/${target} dBm)`;
                }).join('; ');
                const summaryWidth = Math.max(220, performance.length * 5.4 + 32);
                const summaryX = (x1 + x2 - summaryWidth) / 2;
                const summaryY = y - 54;
                markup.push(`<g class="gne-parallel-toggle" data-parallel-toggle="${escapeGneText(parallelKey)}" role="button" tabindex="0" aria-expanded="false" aria-label="Expand ${circuits.length} parallel circuits: ${escapeGneText(circuitDetails)}"><rect x="${summaryX}" y="${summaryY}" width="${summaryWidth}" height="44" rx="5"/><text class="parallel-count" x="${(x1 + x2) / 2}" y="${summaryY + 17}">${circuits.length} parallel circuits · expand</text><text class="parallel-performance" x="${(x1 + x2) / 2}" y="${summaryY + 34}">${escapeGneText(performance)}</text><title>${escapeGneText(circuitDetails)}</title></g>`);
                return;
            }
            if (circuits.length > 1 && expanded) {
                const collapseY = y - cardStride * (circuits.length + 1);
                const collapseLabel = `Hide ${circuits.length} parallel circuits`;
                markup.push(`<g class="gne-parallel-toggle expanded" data-parallel-toggle="${escapeGneText(parallelKey)}" role="button" tabindex="0" aria-expanded="true" aria-label="${collapseLabel}"><rect x="${(x1 + x2) / 2 - 86}" y="${collapseY}" width="172" height="26" rx="4"/><text class="parallel-count" x="${(x1 + x2) / 2}" y="${collapseY + 17}">${collapseLabel}</text><title>${collapseLabel}</title></g>`);
            }
            circuits.forEach((circuit, circuitIndex) => {
                const utilization = circuit.bwUtil == null || circuit.bwUtil === '' ? 'NA' : `${circuit.bwUtil}%`;
                const linkName = String(circuit.linkName || `${circuit.source} - ${circuit.target}`);
                const safeLinkName = escapeGneText(linkName);
                const sourceReading = parseGneRsl(circuit.rslSource);
                const targetReading = parseGneRsl(circuit.rslTarget);
                const sourceRsl = sourceReading === null ? 'N/A' : sourceReading.toFixed(1);
                const targetRsl = targetReading === null ? 'N/A' : targetReading.toFixed(1);
                const rsl = `RSL ${sourceRsl} / ${targetRsl} dBm`;
                const rslTone = getGneRslClass(circuit.rslSource, circuit.rslTarget);
                const frequency = getFreqDisplay(circuit.freqKey);
                const configuration = String(circuit.protection || '').trim();
                const frequencyConfig = configuration ? `${frequency.label} · ${configuration}` : frequency.label;
                const badgeWidth = Math.max(220, linkName.length * 5.8 + 32, frequencyConfig.length * 5.8 + 32, rsl.length * 5.5 + 32);
                const badgeX = (x1 + x2 - badgeWidth) / 2;
                const badgeY = y - cardStride * (circuits.length - circuitIndex);
                const badgeHeight = 60;
                const tone = getGneUtilizationClass(circuit.bwUtil);
                markup.push(`<g class="gne-map-edge ${tone} ${rslTone} freq-${frequency.cls}" data-link-index="${circuit.linkIndex}" role="button" tabindex="0" aria-label="Open ${safeLinkName}, ${escapeGneText(frequencyConfig)}, BW utilization ${utilization}, ${rsl}"><rect class="circuit-card" x="${badgeX}" y="${badgeY}" width="${badgeWidth}" height="${badgeHeight}" rx="4"/><rect class="frequency-swatch" x="${badgeX}" y="${badgeY}" width="4" height="${badgeHeight}" rx="2"/><text class="link-name-label" x="${(x1 + x2) / 2}" y="${badgeY + 12}">${safeLinkName}</text><text class="frequency-label" x="${(x1 + x2) / 2}" y="${badgeY + 26}">${escapeGneText(frequencyConfig)}</text><text class="bw-label" x="${(x1 + x2) / 2}" y="${badgeY + 40}">BW ${utilization}</text><text class="rsl-label" x="${(x1 + x2) / 2}" y="${badgeY + 54}">${rsl}</text><title>${safeLinkName} · ${escapeGneText(frequencyConfig)} · BW ${utilization} · ${rsl}</title></g>`);
            });
        });
        nodes.forEach((node, nodeIndex) => {
            if (!node) return;
            const x = startX + step * nodeIndex;
            const isSource = nodeIndex === 0;
            const isDestination = nodeIndex === nodes.length - 1;
            markup.push(`<circle class="gne-map-node ${isSource ? 'source' : (isDestination ? 'destination' : 'relay')}" cx="${x}" cy="${y}" r="${isSource || isDestination ? 8 : 6}"/><text class="gne-map-node-label" x="${x}" y="${y + 42}" text-anchor="middle">${escapeGneText(node)}</text>`);
        });
        markup.push('</g>');
    });
    gneMap.setAttribute('viewBox', `0 0 ${width} ${height}`);
    gneMap.setAttribute('width', width);
    gneMap.setAttribute('height', height);
    gneMap.style.minWidth = `${width}px`;
    gneMap.innerHTML = markup.join('');
    gneMap.classList.remove('hidden');
    empty.classList.add('hidden');
}

function getGneRouteReport(route) {
    const routeNodes = [route.links[0]?.source, ...route.links.map(edge => edge.target)].filter(Boolean);
    const routeSequence = routeNodes.join(' → ');
    const circuitCount = route.links.reduce((count, edge) => count + (edge.parallelLinks?.length || 1), 0);
    const parallelCount = circuitCount - route.hops;
    const routeSize = parallelCount > 0
        ? `${route.hops} hops · ${circuitCount} circuits (${parallelCount} parallel)`
        : `${route.hops} link${route.hops === 1 ? '' : 's'}`;
    const utilization = route.avgUtilization == null ? 'BW unavailable' : `${route.avgUtilization.toFixed(1)}% avg BW`;
    const routeTags = [
        route.isShortest ? 'Shortest' : '',
        route.isLeastUtilized ? 'Lowest BW' : '',
    ].filter(Boolean).join(' · ');
    const sections = [
        {
            title: 'Destination',
            fields: [
                ['GNE', route.gne.codeSite],
                ['Site name', route.gne.siteName || 'Unnamed GNE'],
                ['Wilaya', route.gne.wilaya],
            ],
        },
        {
            title: 'Route summary',
            fields: [
                ['Path', routeSequence],
                ['Route length', routeSize],
                ['Average bandwidth', utilization],
                ['Route highlight', routeTags],
            ],
        },
    ];
    route.links.forEach((edge, hopIndex) => {
        const circuits = edge.parallelLinks?.length ? edge.parallelLinks : [edge];
        circuits.forEach(circuit => {
            const linkName = String(circuit.linkName || `${circuit.source} - ${circuit.target}`);
            const frequency = getFreqDisplay(circuit.freqKey).label;
            const configuration = String(circuit.protection || '').trim();
            const frequencyConfig = configuration ? `${frequency} · ${configuration}` : frequency;
            const bandwidth = circuit.bwUtil == null || circuit.bwUtil === '' ? 'NA' : `${circuit.bwUtil}%`;
            const sourceReading = parseGneRsl(circuit.rslSource);
            const targetReading = parseGneRsl(circuit.rslTarget);
            const sourceRsl = sourceReading === null ? 'N/A' : sourceReading.toFixed(1);
            const targetRsl = targetReading === null ? 'N/A' : targetReading.toFixed(1);
            sections.push({
                title: `Hop ${hopIndex + 1}: ${edge.source} → ${edge.target} · ${linkName}`,
                fields: [
                    ['Frequency / configuration', frequencyConfig],
                    ['BW', bandwidth],
                    ['RSL', `RSL ${sourceRsl} / ${targetRsl} dBm`],
                ],
            });
        });
    });
    return makeDisplayReport(`Path: ${gneExplorerState.siteCode} → ${route.gne.codeSite}`, sections);
}

function renderGneRouteList(routes) {
    if (!routes.length) {
        gneRouteList.innerHTML = '';
        return;
    }
    gneRouteList.innerHTML = routes.map((route, index) => {
        const labels = [route.isShortest ? '<span class="route-tag shortest-tag">Shortest</span>' : '', route.isLeastUtilized ? '<span class="route-tag efficient-tag">Lowest BW</span>' : ''].join('');
        const utilization = route.avgUtilization == null ? 'BW unavailable' : `${route.avgUtilization.toFixed(1)}% avg BW`;
        const routeNodes = [route.links[0]?.source, ...route.links.map(edge => edge.target)].filter(Boolean);
        const routeSequence = routeNodes.map(escapeGneText).join(' → ');
        const circuitCount = route.links.reduce((count, edge) => count + (edge.parallelLinks?.length || 1), 0);
        const parallelCount = circuitCount - route.hops;
        const routeSize = parallelCount > 0
            ? `${route.hops} hops · ${circuitCount} circuits (${parallelCount} parallel)`
            : `${route.hops} link${route.hops === 1 ? '' : 's'}`;
        const routeActions = createCopyActionsMarkup(`path to ${route.gne.codeSite}`);
        const routeMarkup = `<div class="gne-route-item"><span class="route-index">${String(index + 1).padStart(2, '0')}</span><button type="button" class="route-select" data-gne-code="${escapeGneText(route.gne.codeSite)}"><span class="route-main"><strong>${escapeGneText(route.gne.codeSite)} <small>${escapeGneText(route.gne.siteName || 'Unnamed GNE')}</small></strong><span>${routeSize} · ${escapeGneText(route.gne.wilaya)}</span><small class="route-sequence">${routeSequence}</small></span></button><span class="route-metrics">${labels}<small>${utilization}</small></span>${routeActions}</div>`;
        return routeMarkup;
    }).join('');
    [...gneRouteList.querySelectorAll('.gne-route-item')].forEach((item, index) => {
        const route = routes[index];
        attachCopyActions(item, () => getGneRouteReport(route), `Path to ${route.gne.codeSite}`);
    });
}

function showGneLinkDetail(index) {
    const link = gneExplorerState.links[index];
    if (!link) return;
    $('gneDetailTitle').textContent = link.linkName || `${link.srcNE} - ${link.sinkNE}`;
    const preservedCards = [...cardGrid.childNodes];
    renderCards([link]);
    gneDetailCard.replaceChildren(...[...cardGrid.children]);
    cardGrid.replaceChildren(...preservedCards);
    gneLinkDetail.classList.remove('hidden');
    gneLinkDetail.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ============================================================
//  EXPORT
// ============================================================
function exportData() {
    if (!mergedData || mergedData.length === 0) {
        showToast('No data to export. Please load MLR and congestion data first.', 'error');
        return;
    }

    if (typeof XLSX === 'undefined') {
        showToast('Excel export library did not load. Refresh the page and try again.', 'error');
        return;
    }
    exportBtn.disabled = true;
    exportBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Exporting...';
    try {
        const columns = [
            ['linkName', 'Link Name'], ['vendor', 'Vendor'], ['wilaya', 'Wilaya'], ['protection', 'Protection'],
            ['srcNE', 'Source NE'], ['srcBoard', 'Source Board'], ['sinkNE', 'Sink NE'], ['sinkBoard', 'Sink Board'],
            ['level', 'Level (Mbit/s)'], ['levelRaw', 'Level Raw'], ['srcFreq', 'Source Frequency (GHz)'],
            ['skFreq', 'Sink Frequency (GHz)'], ['freqKey', 'Frequency Band'], ['freqMismatch', 'Frequency Mismatch'],
            ['type', 'Link Type'], ['plaId', 'PLA ID'], ['srcEquip', 'Source Equipment'], ['skEquip', 'Sink Equipment'],
            ['srcStation', 'Source Station Type'], ['skStation', 'Sink Station Type'], ['srcFreqMHz', 'Source NE Frequency (MHz)'],
            ['skFreqMHz', 'Sink NE Frequency (MHz)'], ['srcXPICPolarization', 'Source XPIC Polarization'],
            ['skXPICPolarization', 'Sink XPIC Polarization'], ['srcRadio', 'Source Radio Mode'], ['skRadio', 'Sink Radio Mode'],
            ['srcTx', 'Source Tx Power (dBm)'], ['skTx', 'Sink Tx Power (dBm)'], ['srcRx', 'Source Rx Power (dBm)'],
            ['skRx', 'Sink Rx Power (dBm)'], ['srcGuarE1', 'Source Guaranteed E1'], ['skGuarE1', 'Sink Guaranteed E1'],
            ['bwUtil', 'BW Utilization (%)'], ['bwKbps', 'BW Utilization (kbps)'], ['drop', 'Drop (%)'], ['rang', 'Rang(%)']
        ];
        const rows = mergedData.map(link => {
            const congestion = link.congestion || {};
            return Object.fromEntries(columns.map(([key, label]) => [label, key in congestion ? congestion[key] : link[key] ?? null]));
        });
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows), 'Merged Data');
        const summary = Object.values(congestionData).filter(Boolean).reduce((result, data) => ({ ...result, ...(data.summary || {}) }), {});
        const summaryRows = Object.entries(summary).map(([wilaya, stats]) => ({
            Wilaya: wilaya, '70-80%': stats['70-80%'] || 0, '80-90%': stats['80-90%'] || 0,
            '90-100%': stats['90-100%'] || 0, Total: stats.total || 0
        }));
        if (summaryRows.length) XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(summaryRows), 'Congestion Summary');
        XLSX.writeFile(workbook, 'microwave_links_export.xlsx');
        showToast('Export successful!', 'success');
    } catch (err) {
        showToast('Export error: ' + err.message, 'error');
    } finally {
        exportBtn.disabled = false;
        exportBtn.innerHTML = '<i class="fas fa-file-excel"></i> Export Excel';
    }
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

fileInputNokiaLinkTable.addEventListener('change', function(e) {
    const file = this.files[0];
    if (!file) return;
    uploadNokiaLinkTable(file);
    this.value = '';
});

fileInputNokiaCongestion.addEventListener('change', function(e) {
    const file = this.files[0];
    if (!file) return;
    uploadNokiaCongestion(file);
    this.value = '';
});

fileInputGNE.addEventListener('change', function(e) {
    const file = this.files[0];
    if (!file) return;
    uploadGneWorkbook(file);
    this.value = '';
});

exportBtn.addEventListener('click', exportData);

overviewTab.addEventListener('click', () => switchAnalyzerView('overview'));
analysisTab.addEventListener('click', () => switchAnalyzerView('analysis'));
gneTab.addEventListener('click', () => switchAnalyzerView('gne'));
backhaulTab.addEventListener('click', () => switchAnalyzerView('backhaul'));
uploadsTab.addEventListener('click', () => switchAnalyzerView('uploads'));
document.querySelector('.workspace-tabs').addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...document.querySelectorAll('.workspace-tab')];
    const currentIndex = tabs.indexOf(document.activeElement);
    if (currentIndex < 0) return;
    event.preventDefault();
    const nextIndex = event.key === 'Home' ? 0
        : event.key === 'End' ? tabs.length - 1
            : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[nextIndex].click();
    tabs[nextIndex].focus();
});
gneUploadBtn.addEventListener('click', () => gneFileInput.click());
gneFileInput.addEventListener('change', function() {
    uploadGneWorkbook(this.files[0]);
    this.value = '';
});
gneSiteSearch.addEventListener('input', renderGneSiteOptions);
gneSiteOptions.addEventListener('click', event => {
    const result = event.target.closest('[data-site-code]');
    if (result) selectGneSourceSite(result.dataset.siteCode);
});
$('gneSiteClear').addEventListener('click', clearGneSourceSite);
gneSiteFacetFields.forEach(([, id]) => $(id).addEventListener('change', renderGneSiteOptions));

updateGneWorkbookControls();
gneSearch.addEventListener('input', renderGneRoutes);
gneSelect.addEventListener('change', renderGneRoutes);
gneFilterFields.forEach(([, id]) => $(id).addEventListener('change', renderGneRoutes));
$('gneResetFilters').addEventListener('click', () => {
    gneFilterFields.forEach(([, id]) => { $(id).value = ''; });
    $('gneSearch').value = '';
    $('gneSelect').value = '';
    renderGneRoutes();
});
gneMap.addEventListener('click', event => {
    const toggle = event.target.closest('[data-parallel-toggle]');
    if (toggle) {
        const key = toggle.dataset.parallelToggle;
        if (gneExplorerState.expandedParallelHops.has(key)) gneExplorerState.expandedParallelHops.delete(key);
        else gneExplorerState.expandedParallelHops.add(key);
        renderGneRoutes();
        return;
    }
    const edge = event.target.closest('[data-link-index]');
    if (edge) showGneLinkDetail(Number(edge.dataset.linkIndex));
});
gneMap.addEventListener('keydown', event => {
    if ((event.key === 'Enter' || event.key === ' ') && event.target.closest('[data-parallel-toggle]')) {
        event.preventDefault();
        event.target.closest('[data-parallel-toggle]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    } else if ((event.key === 'Enter' || event.key === ' ') && event.target.closest('[data-link-index]')) {
        event.preventDefault();
        showGneLinkDetail(Number(event.target.closest('[data-link-index]').dataset.linkIndex));
    }
});
gneRouteList.addEventListener('click', event => {
    const routeButton = event.target.closest('[data-gne-code]');
    if (!routeButton) return;
    $('gneSelect').value = routeButton.dataset.gneCode;
    gneLinkDetail.classList.add('hidden');
    renderGneRoutes();
    $('gneMapWrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('gneRouteExport').addEventListener('click', async event => {
    const button = event.target.closest('[data-copy-routes]');
    if (!button) return;
    event.stopPropagation();
    const routes = getFilteredGneRoutes();
    const selectedCode = $('gneSelect').value;
    const visibleRoutes = selectedCode ? routes.filter(route => route.gne.codeSite === selectedCode) : routes;
    const title = `Paths from ${gneExplorerState.siteCode}`;
    const sections = visibleRoutes.flatMap(route => {
        const pathReport = getGneRouteReport(route);
        return [
            {
                title: `${gneExplorerState.siteCode} → ${route.gne.codeSite}`,
                fields: [
                    ['Site name', route.gne.siteName || 'Unnamed GNE'],
                    ['Wilaya', route.gne.wilaya],
                ],
            },
            ...pathReport.sections.filter(section => section.title !== 'Destination'),
        ];
    });
    const report = makeDisplayReport(title, sections);
    try {
        if (button.dataset.copyRoutes === 'text') {
            await copyFormattedData(report);
            showToast('All visible paths copied as text', 'success');
        } else {
            await copyDataAsImage(report);
            showToast('All visible paths image copied', 'success');
        }
    } catch (error) {
        showToast(`Could not copy visible paths: ${error.message}`, 'error');
    }
});
$('gneCloseDetail').addEventListener('click', () => gneLinkDetail.classList.add('hidden'));

if (systemStatusEl) {
    systemStatusEl.addEventListener('click', handleSystemStatusActivate);
    systemStatusEl.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
            e.preventDefault();
            handleSystemStatusActivate();
        }
    });
}
updateSystemStatus();

uploadZoneMLR.addEventListener('dragover', e => { e.preventDefault(); uploadZoneMLR.style.borderColor = 'var(--accent)'; });
uploadZoneMLR.addEventListener('dragleave', () => { uploadZoneMLR.style.borderColor = ''; });
uploadZoneMLR.addEventListener('drop', e => {
    e.preventDefault();
    uploadZoneMLR.style.borderColor = '';
    const file = e.dataTransfer.files[0];
    if (file && file.name.endsWith('.csv')) uploadMLR(file);
    else showToast('Please drop a CSV file', 'error');
});

uploadZoneCongestion.addEventListener('dragover', e => { e.preventDefault(); uploadZoneCongestion.style.borderColor = 'var(--accent)'; });
uploadZoneCongestion.addEventListener('dragleave', () => { uploadZoneCongestion.style.borderColor = ''; });
uploadZoneCongestion.addEventListener('drop', e => {
    e.preventDefault();
    uploadZoneCongestion.style.borderColor = '';
    const file = e.dataTransfer.files[0];
    if (file && (file.name.endsWith('.xlsx') || file.name.endsWith('.xls'))) uploadCongestion(file);
    else showToast('Please drop an Excel file (.xlsx/.xls)', 'error');
});

uploadZoneNokiaLinkTable.addEventListener('drop', e => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file && (file.name.endsWith('.xlsx') || file.name.endsWith('.xls'))) uploadNokiaLinkTable(file);
    else showToast('Please drop a Nokia Link Table Excel file', 'error');
});

uploadZoneNokiaCongestion.addEventListener('drop', e => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file && (file.name.endsWith('.xlsx') || file.name.endsWith('.xls'))) uploadNokiaCongestion(file);
    else showToast('Please drop a Nokia congestion Excel file', 'error');
});

uploadZoneGNE.addEventListener('dragover', e => { e.preventDefault(); uploadZoneGNE.style.borderColor = 'var(--accent)'; });
uploadZoneGNE.addEventListener('dragleave', () => { uploadZoneGNE.style.borderColor = ''; });
uploadZoneGNE.addEventListener('drop', e => {
    e.preventDefault();
    uploadZoneGNE.style.borderColor = '';
    const file = e.dataTransfer.files[0];
    if (file && (file.name.endsWith('.xlsx') || file.name.endsWith('.xls'))) uploadGneWorkbook(file);
    else showToast('Please drop a GNE workbook Excel file (.xlsx/.xls)', 'error');
});

if (toggleUploadsBtn && uploadSection) {
    toggleUploadsBtn.addEventListener('click', () => {
        switchAnalyzerView('uploads');
    });
}

const clearSavedFilesBtn = $('clearSavedFilesBtn');
if (clearSavedFilesBtn) {
    clearSavedFilesBtn.addEventListener('click', async () => {
        try {
            await clearSavedFiles();
            const indicator = $('localFilesStatus');
            if (indicator) indicator.textContent = 'Saved files forgotten from this browser';
            showToast('Saved files removed from this browser', 'success');
        } catch (error) {
            showToast('Could not forget saved files: ' + error.message, 'error');
        }
    });
}

restoreSavedFiles();

if (cardViewBtn) {
    cardViewBtn.addEventListener('click', () => {
        if (currentView === 'cards') return;
        currentView = 'cards';
        cardViewBtn.classList.add('active');
        if (tableViewBtn) tableViewBtn.classList.remove('active');
        applyFiltersAndRender();
    });
}
if (tableViewBtn) {
    tableViewBtn.addEventListener('click', () => {
        if (currentView === 'table') return;
        currentView = 'table';
        tableViewBtn.classList.add('active');
        if (cardViewBtn) cardViewBtn.classList.remove('active');
        applyFiltersAndRender();
    });
}

function setupWilayaDropdown(container, button, menu, searchInput, optionsList) {
    if (!container || !button || !menu) return;
    button.addEventListener('click', event => {
        event.stopPropagation();
        const isOpen = !menu.classList.contains('hidden');
        menu.classList.toggle('hidden', isOpen);
        button.classList.toggle('open', !isOpen);
        button.setAttribute('aria-expanded', String(!isOpen));
        if (!isOpen && searchInput) searchInput.focus();
    });
    menu.addEventListener('click', event => event.stopPropagation());
    document.addEventListener('click', event => {
        if (container.contains(event.target)) return;
        menu.classList.add('hidden');
        button.classList.remove('open');
        button.setAttribute('aria-expanded', 'false');
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || menu.classList.contains('hidden')) return;
        menu.classList.add('hidden');
        button.classList.remove('open');
        button.setAttribute('aria-expanded', 'false');
        button.focus();
    });
    if (searchInput) {
        searchInput.addEventListener('input', event => {
            filterWilayaOptions(event.target.value, optionsList);
        });
    }
}

setupWilayaDropdown(wilayaMultiselect, wilayaDropdownBtn, wilayaDropdownMenu, wilayaSearchInput, wilayaOptionsList);
setupWilayaDropdown(wilayaChartMultiselect, wilayaChartDropdownBtn, wilayaChartDropdownMenu, wilayaChartSearchInput, wilayaChartOptionsList);

function selectVisibleWilayas(optionsList) {
    if (!optionsList) return;
    optionsList.querySelectorAll('.multiselect-option:not(.hidden) input[type="checkbox"]').forEach(checkbox => {
        selectedWilayas.add(checkbox.value);
    });
    syncWilayaCheckboxes();
    updateWilayaDropdownLabel();
    currentPage = 1;
    applyFiltersAndRender();
}

function clearWilayaSelection() {
    selectedWilayas.clear();
    syncWilayaCheckboxes();
    updateWilayaDropdownLabel();
    currentPage = 1;
    applyFiltersAndRender();
}

if (wilayaSelectAllBtn) wilayaSelectAllBtn.addEventListener('click', () => selectVisibleWilayas(wilayaOptionsList));
if (wilayaChartSelectAllBtn) wilayaChartSelectAllBtn.addEventListener('click', () => selectVisibleWilayas(wilayaChartOptionsList));
if (wilayaClearAllBtn) wilayaClearAllBtn.addEventListener('click', clearWilayaSelection);
if (wilayaChartClearAllBtn) wilayaChartClearAllBtn.addEventListener('click', clearWilayaSelection);
if (wilayaChartResetBtn) {
    wilayaChartResetBtn.addEventListener('click', () => {
        syncRegionFilters('');
        selectedWilayas.clear();
        if (wilayaSearchInput) wilayaSearchInput.value = '';
        if (wilayaChartSearchInput) wilayaChartSearchInput.value = '';
        [wilayaDropdownMenu, wilayaChartDropdownMenu].forEach(menu => menu?.classList.add('hidden'));
        [wilayaDropdownBtn, wilayaChartDropdownBtn].forEach(button => {
            button?.classList.remove('open');
            button?.setAttribute('aria-expanded', 'false');
        });
        syncWilayaCheckboxes();
        updateWilayaDropdownLabel();
        populateWilayaFilter();
        currentPage = 1;
        applyFiltersAndRender();
    });
}

// Congestion multi-select dropdown interactions
if (congestionDropdownBtn && congestionDropdownMenu) {
    congestionDropdownBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = !congestionDropdownMenu.classList.contains('hidden');
        if (isOpen) {
            congestionDropdownMenu.classList.add('hidden');
            congestionDropdownBtn.classList.remove('open');
            congestionDropdownBtn.setAttribute('aria-expanded', 'false');
        } else {
            congestionDropdownMenu.classList.remove('hidden');
            congestionDropdownBtn.classList.add('open');
            congestionDropdownBtn.setAttribute('aria-expanded', 'true');
        }
    });

    congestionDropdownMenu.addEventListener('click', (e) => {
        e.stopPropagation();
    });

    document.addEventListener('click', (e) => {
        if (congestionMultiselect && !congestionMultiselect.contains(e.target)) {
            congestionDropdownMenu.classList.add('hidden');
            congestionDropdownBtn.classList.remove('open');
            congestionDropdownBtn.setAttribute('aria-expanded', 'false');
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !congestionDropdownMenu.classList.contains('hidden')) {
            congestionDropdownMenu.classList.add('hidden');
            congestionDropdownBtn.classList.remove('open');
            congestionDropdownBtn.setAttribute('aria-expanded', 'false');
        }
    });
}

if (congestionSelectAllBtn) {
    congestionSelectAllBtn.addEventListener('click', () => {
        if (!congestionOptionsList) return;
        const checkboxes = congestionOptionsList.querySelectorAll('input[type="checkbox"]');
        checkboxes.forEach(cb => {
            cb.checked = true;
            selectedCongestions.add(cb.value);
        });
        updateCongestionDropdownLabel();
        currentPage = 1;
        applyFiltersAndRender();
    });
}

if (congestionClearAllBtn) {
    congestionClearAllBtn.addEventListener('click', () => {
        selectedCongestions.clear();
        if (congestionOptionsList) {
            const checkboxes = congestionOptionsList.querySelectorAll('input[type="checkbox"]');
            checkboxes.forEach(cb => cb.checked = false);
        }
        updateCongestionDropdownLabel();
        currentPage = 1;
        applyFiltersAndRender();
    });
}

// Frequency multi-select dropdown interactions
if (freqDropdownBtn && freqDropdownMenu) {
    freqDropdownBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = !freqDropdownMenu.classList.contains('hidden');
        if (isOpen) {
            freqDropdownMenu.classList.add('hidden');
            freqDropdownBtn.classList.remove('open');
            freqDropdownBtn.setAttribute('aria-expanded', 'false');
        } else {
            freqDropdownMenu.classList.remove('hidden');
            freqDropdownBtn.classList.add('open');
            freqDropdownBtn.setAttribute('aria-expanded', 'true');
        }
    });

    freqDropdownMenu.addEventListener('click', (e) => {
        e.stopPropagation();
    });

    document.addEventListener('click', (e) => {
        if (freqMultiselect && !freqMultiselect.contains(e.target)) {
            freqDropdownMenu.classList.add('hidden');
            freqDropdownBtn.classList.remove('open');
            freqDropdownBtn.setAttribute('aria-expanded', 'false');
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !freqDropdownMenu.classList.contains('hidden')) {
            freqDropdownMenu.classList.add('hidden');
            freqDropdownBtn.classList.remove('open');
            freqDropdownBtn.setAttribute('aria-expanded', 'false');
        }
    });
}

if (freqSelectAllBtn) {
    freqSelectAllBtn.addEventListener('click', () => {
        if (!freqOptionsList) return;
        const checkboxes = freqOptionsList.querySelectorAll('input[type="checkbox"]');
        checkboxes.forEach(cb => {
            cb.checked = true;
            selectedFreqs.add(cb.value);
        });
        updateFreqDropdownLabel();
        currentPage = 1;
        applyFiltersAndRender();
    });
}

if (freqClearAllBtn) {
    freqClearAllBtn.addEventListener('click', () => {
        selectedFreqs.clear();
        if (freqOptionsList) {
            const checkboxes = freqOptionsList.querySelectorAll('input[type="checkbox"]');
            checkboxes.forEach(cb => cb.checked = false);
        }
        updateFreqDropdownLabel();
        currentPage = 1;
        applyFiltersAndRender();
    });
}

let searchRenderTimer = null;
searchInput.addEventListener('input', () => {
    currentPage = 1;
    clearTimeout(searchRenderTimer);
    searchRenderTimer = setTimeout(applyFiltersAndRender, 300);
});
regionFilter.addEventListener('change', () => {
    syncRegionFilters(regionFilter.value);
    populateWilayaFilter();
    currentPage = 1;
    applyFiltersAndRender();
});
regionChartFilter.addEventListener('change', () => {
    syncRegionFilters(regionChartFilter.value);
    populateWilayaFilter();
    currentPage = 1;
    applyFiltersAndRender();
});
vendorFilter.addEventListener('change', () => { currentPage = 1; applyFiltersAndRender(); });
typeFilter.addEventListener('change', () => { currentPage = 1; applyFiltersAndRender(); });
const mismatchFilter = $('mismatchFilter');
if (mismatchFilter) {
    mismatchFilter.addEventListener('change', () => { currentPage = 1; applyFiltersAndRender(); });
}
sortSelect.addEventListener('change', () => { currentPage = 1; applyFiltersAndRender(); });

// Wilaya chart sort selector
const wilayaSortSelect = $('wilayaSortSelect');
if (wilayaSortSelect) {
    wilayaSortSelect.addEventListener('change', (e) => {
        wilayaChartSortMode = e.target.value;
        renderWilayaCongestionChart(filteredData.length > 0 ? filteredData : mergedData);
    });
}

// Wilaya chart scale toggle
if (wilayaScaleToggleBtn) {
    wilayaScaleToggleBtn.addEventListener('click', () => {
        wilayaChartScaleMode = wilayaChartScaleMode === 'logarithmic' ? 'linear' : 'logarithmic';
        if (wilayaScaleIcon) {
            wilayaScaleIcon.className = wilayaChartScaleMode === 'logarithmic' ? 'fas fa-chart-line' : 'fas fa-chart-bar';
        }
        if (wilayaScaleLabel) {
            wilayaScaleLabel.textContent = wilayaChartScaleMode === 'logarithmic' ? 'Log Scale' : 'Linear Scale';
        }
        renderWilayaCongestionChart(filteredData.length > 0 ? filteredData : mergedData);
    });
}

function resetAllFilters() {
    searchInput.value = '';
    regionFilter.value = '';
    regionChartFilter.value = '';
    selectedWilayas.clear();
    if (wilayaSearchInput) wilayaSearchInput.value = '';
    if (wilayaChartSearchInput) wilayaChartSearchInput.value = '';
    vendorFilter.value = '';
    selectedFreqs.clear();
    typeFilter.value = '';
    selectedCongestions.clear();
    if (mismatchFilter) mismatchFilter.checked = false;
    sortSelect.value = 'bwUtil-desc';
    populateWilayaFilter();
    populateCongestionFilter();
    populateFreqFilter();
    syncWilayaCheckboxes();
    updateWilayaDropdownLabel();
    [wilayaDropdownMenu, wilayaChartDropdownMenu].forEach(menu => menu?.classList.add('hidden'));
    [wilayaDropdownBtn, wilayaChartDropdownBtn].forEach(button => {
        button?.classList.remove('open');
        button?.setAttribute('aria-expanded', 'false');
    });
    if (freqDropdownMenu) freqDropdownMenu.classList.add('hidden');
    if (freqDropdownBtn) {
        freqDropdownBtn.classList.remove('open');
        freqDropdownBtn.setAttribute('aria-expanded', 'false');
    }
    currentPage = 1;
    applyFiltersAndRender();
}

clearBtn.addEventListener('click', resetAllFilters);
const overviewResetBtn = $('overviewResetBtn');
if (overviewResetBtn) overviewResetBtn.addEventListener('click', resetAllFilters);

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    if (!localStorage.getItem('mw-theme')) {
        setTheme(e.matches ? 'dark' : 'light');
        if (chartInstance) updateChartColors();
        if (congestionChartInstance) updateCongestionChartColors();
    }
});
