/**
 * EnergyCard Web Component
 * Targeta de balanç energètic per al dashboard.
 *
 * Mostra tres nodos en triangle equilàter:
 *  - Solar: generació fotovoltaica assignada (GeneracioSolar)
 *  - Consum: consum propi de l'usuari (meu consum)
 *  - Xarxa: balanç = consum - generació (potencia de xarxa, importació o exportació)
 *
 * Les dades es obtenen de l'endpoint /api/power/difference i s'actualitzen
 * per polling cada X mil·lisegonds (per defecte 30s, igual que el TTL del cache del backend).
 */
class EnergyCard extends HTMLElement {
    constructor() {
        super();

        this.attachShadow({ mode: 'open' });

        // Configuració
        this._maxKw = { solar: 6, consum: 6, grid: 6 };
        this._loadMaxKw();
        this._CIRCUMFERENCE = 2 * Math.PI * 45;
        this._interval = 30000;
        this._timer = null;

        // Dades actuals
        this._data = {
            solar: 0,      // kW generació solar assignada
            consum: 0,     // kW consum
            grid: 0,       // kW xarxa (negatiu = exportació, positiu = importació)
            status: 'balanced' // surplus | from_grid | balanced
        };

        this._boundFetch = this.fetchData.bind(this);
        this._apiRetryCount = 0;
    }

    static get observedAttributes() {
        return ['interval'];
    }
    connectedCallback() {
        this._readAttributes();
        this.render();
        this.fetchData();
        this.startPolling();
    }

    disconnectedCallback() {
        this.stopPolling();
    }

    attributeChangedCallback(name, oldValue, newValue) {
        if (name === 'interval' && newValue) {
            const v = parseInt(newValue, 10);
            if (!isNaN(v) && v > 0) {
                this._interval = v;
                this.restartPolling();
            }
        }
    }

    _readAttributes() {
        const attr = this.getAttribute('interval');
        if (attr) {
            const v = parseInt(attr, 10);
            if (!isNaN(v) && v > 0) this._interval = v;
        }
    }

    _loadMaxKw() {
        try {
            const raw = localStorage.getItem('energyCard.maxKw');
            if (!raw) return;
            const saved = JSON.parse(raw);
            ['solar', 'consum', 'grid'].forEach((key) => {
                const value = Number(saved[key]);
                if (Number.isFinite(value) && value > 0) {
                    this._maxKw[key] = Math.round(value * 10) / 10;
                }
            });
        } catch (e) {
            // Sense persistència si localStorage no està disponible
        }
    }

    _saveMaxKw() {
        try {
            localStorage.setItem('energyCard.maxKw', JSON.stringify(this._maxKw));
        } catch (e) {
            // Sense persistència si localStorage no està disponible
        }
    }

    _onMaxInput(input) {
        const gauge = input.dataset.gauge;
        if (!gauge || !(gauge in this._maxKw)) return;
        const value = parseFloat(input.value);
        if (!Number.isFinite(value) || value <= 0) return;
        this._maxKw[gauge] = Math.round(value * 10) / 10;
        this._saveMaxKw();
        this.updateData(this._data);
    }

    _onMaxChange(input) {
        const gauge = input.dataset.gauge;
        if (!gauge || !(gauge in this._maxKw)) return;
        const value = parseFloat(input.value);
        if (!Number.isFinite(value) || value <= 0) {
            input.value = this._maxKw[gauge];
            return;
        }
        this._maxKw[gauge] = Math.round(value * 10) / 10;
        input.value = this._maxKw[gauge];
        this._saveMaxKw();
        this.updateData(this._data);
    }

    // ==================== RENDER ====================

    render() {
        this.shadowRoot.innerHTML = `<style>
    :host {
        --node-size: 124px;
        display: block;
        width: 100%;
        height: auto;
        max-width: none;
        font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
    }

    .energy-card {
        background: #ffffff;
        border-radius: 20px;
        padding: 24px;
        border: 1px solid #e3e7ee;
        box-shadow: 0 8px 24px rgba(20, 30, 50, 0.08);
        color: #1a1d24;
        height: auto;
        display: flex;
        flex-direction: column;
        box-sizing: border-box;
    }

    .energy-card h2 {
        margin: 0 0 4px;
        font-size: 16px;
        font-weight: 600;
    }

    .energy-card .subtitle {
        font-size: 12px;
        color: #7a8493;
        margin-bottom: 16px;
    }

    .triangle-wrapper {
        position: relative;
        width: 100%;
        height: auto;
        aspect-ratio: auto;
        flex: 1;
        min-height: 350px;
    }

    .triangle-svg {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        overflow: visible;
        display: block;
    }

    .node {
        position: absolute;
        width: var(--node-size);
        height: var(--node-size);
        transform: translate(-50%, -50%);
        display: flex;
        justify-content: center;
        align-items: center;
    }

    .node .ring-svg {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        transform: rotate(-90deg);
    }

    .node .ring-track {
        fill: #ffffff;
        stroke: #eef1f6;
        stroke-width: 5;
    }

    .node .ring-progress {
        fill: none;
        stroke-width: 5;
        stroke-linecap: round;
        transition: stroke-dashoffset 0.8s ease;
    }

    .node .content {
        position: relative;
        z-index: 2;
        text-align: center;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        line-height: 1;
    }

    .node .icon {
        width: 26px;
        height: 26px;
        margin-bottom: 3px;
        stroke-width: 1.8;
    }

    .node .value {
        font-size: 16px;
        font-weight: 700;
        line-height: 1;
    }

    .node .unit {
        font-size: 9px;
        color: #7a8493;
        margin-top: 1px;
    }

    .node .label {
        font-size: 8px;
        text-transform: uppercase;
        letter-spacing: 0.6px;
        color: #7a8493;
        margin-top: 4px;
    }

    .node .pct {
        font-size: 8px;
        color: #7a8493;
        margin-top: 1px;
        opacity: 0.75;
    }

    /* Posicions: triangle equilàter */
    .node.solar  { top: 18%; left: 50%; }
    .node.grid   { top: 82%; left: 82%; }
    .node.consum { top: 82%; left: 18%; }

    /* Colors per node */
    .node.solar  .value,
    .node.solar  .icon { color: #f5a623; stroke: #f5a623; }
    .node.grid   .value,
    .node.grid   .icon { color: #3b7dd8; stroke: #3b7dd8; }
    .node.consum .value,
    .node.consum .icon { color: #e25c4a; stroke: #e25c4a; }

    .node.solar  .ring-progress { stroke: #f5a623; }
    .node.grid   .ring-progress { stroke: #3b7dd8; }
    .node.consum .ring-progress { stroke: #e25c4a; }

    /* Etiquetes de flux */
    .flow-label {
        position: absolute;
        font-size: 10px;
        color: #7a8493;
        background: #ffffff;
        padding: 0 5px;
        transform: translate(-50%, -50%);
        white-space: nowrap;
        z-index: 3;
        transition: opacity 0.4s;
        pointer-events: none;
    }

    .flow-label.export { top: 84%; left: 50%; }
    .flow-label.import { top: 84%; left: 50%; }
    .flow-label.hidden { opacity: 0; }

    .gauge-settings {
        margin-top: 12px;
        padding-top: 8px;
        border-top: 1px solid #eef1f6;
        font-size: 11px;
        color: #7a8493;
    }

    .gauge-settings summary {
        cursor: pointer;
        user-select: none;
        font-size: 11px;
        color: #7a8493;
    }

    .gauge-settings-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 8px;
        margin-top: 8px;
    }

    .gauge-settings label {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
        font-size: 10px;
    }

    .gauge-settings input {
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        padding: 4px 6px;
        border: 1px solid #d7dde7;
        border-radius: 6px;
        background: #ffffff;
        color: #1a1d24;
        font-size: 12px;
    }

    /* Estat textual sota el triangle */
    .status {
        margin-top: 14px;
        font-size: 13px;
        text-align: center;
        color: #7a8493;
        min-height: 18px;
    }

    .status.ok   { color: #2e7d32; }
    .status.warn { color: #e25c4a; }
    .status.neutral { color: #7a8493; }

    @media (max-width: 1024px) {
        :host {
            --node-size: 112px;
            height: auto;
        }

        .energy-card {
            padding: 20px;
            border-radius: 18px;
        }

        .energy-card h2 {
            font-size: 16px;
        }

        .energy-card .subtitle {
            font-size: 12px;
            margin-bottom: 12px;
        }

        .triangle-wrapper {
            height: auto;
            min-height: 320px;
            max-height: 400px;
            aspect-ratio: 16 / 10;
            flex: none;
        }

        .node .icon {
            width: 24px;
            height: 24px;
        }

        .node .value {
            font-size: 16px;
        }

        .status {
            font-size: 13px;
            margin-top: 12px;
        }
    }

    @media (max-width: 600px) {
        :host {
            --node-size: 88px;
            height: auto;
        }

        .energy-card {
            padding: 16px;
            border-radius: 16px;
        }

        .energy-card h2 {
            font-size: 15px;
        }

        .energy-card .subtitle {
            font-size: 11px;
            margin-bottom: 10px;
        }

        .triangle-wrapper {
            height: auto;
            min-height: 250px;
            max-height: 340px;
            aspect-ratio: 4 / 3;
            flex: none;
        }

        .node .icon {
            width: 20px;
            height: 20px;
        }

        .node .value {
            font-size: 14px;
        }

        .node .label {
            font-size: 8px;
        }

        .node .pct {
            font-size: 7px;
        }

        .flow-label {
            font-size: 9px;
        }

        .status {
            font-size: 12px;
            margin-top: 8px;
        }
    }

    @media (max-width: 380px) {
        :host {
            --node-size: 76px;
        }

        .triangle-wrapper {
            min-height: 220px;
            max-height: 300px;
        }

        .node .pct {
            display: none;
        }
    }
</style>

<div class="energy-card">
    <h2>Balanç energètic</h2>
    <div class="subtitle">Planta fotovoltaica · Consum i xarxa en temps real</div>

    <div class="triangle-wrapper" id="triangleWrapper">
        <svg class="triangle-svg" viewBox="0 0 100 100" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
            <defs>
                <marker id="arrow-solar" viewBox="0 0 10 10" refX="8" refY="5"
                        markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                    <path d="M0,0 L10,5 L0,10 z" fill="#f5a623"/>
                </marker>
                <marker id="arrow-grid" viewBox="0 0 10 10" refX="8" refY="5"
                        markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                    <path d="M0,0 L10,5 L0,10 z" fill="#3b7dd8"/>
                </marker>
            </defs>

            <!-- Línies base del triangle -->
            <line x1="50" y1="18" x2="82" y2="82" stroke="#eef1f6" stroke-width="1"/>
            <line x1="50" y1="18" x2="18" y2="82" stroke="#eef1f6" stroke-width="1"/>
            <line x1="18" y1="82" x2="82" y2="82" stroke="#eef1f6" stroke-width="1"/>

            <!-- Fletxes de flux animades (es mostren/oculten per JS) -->
            <line id="flow-solar-consum" x1="50" y1="18" x2="18" y2="82"
                  stroke="#f5a623" stroke-width="1.4" stroke-dasharray="4 6"
                  marker-end="url(#arrow-solar)" style="opacity:0">
                <animate attributeName="stroke-dashoffset" from="20" to="0"
                         dur="1.2s" repeatCount="indefinite"/>
            </line>
            <line id="flow-solar-grid" x1="50" y1="18" x2="82" y2="82"
                  stroke="#f5a623" stroke-width="1.4" stroke-dasharray="4 6"
                  marker-end="url(#arrow-solar)" style="opacity:0">
                <animate attributeName="stroke-dashoffset" from="20" to="0"
                         dur="1.2s" repeatCount="indefinite"/>
            </line>
            <line id="flow-grid-consum" x1="82" y1="82" x2="18" y2="82"
                  stroke="#3b7dd8" stroke-width="1.4" stroke-dasharray="4 6"
                  marker-end="url(#arrow-grid)" style="opacity:0">
                <animate attributeName="stroke-dashoffset" from="20" to="0"
                         dur="1.2s" repeatCount="indefinite"/>
            </line>
        </svg>
        <!-- Node superior: Generació solar -->
        <div class="node solar" id="node-solar">
            <svg class="ring-svg" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
                <circle class="ring-track" cx="50" cy="50" r="45"/>
                <circle class="ring-progress" cx="50" cy="50" r="45"
                        stroke-dasharray="282.7" stroke-dashoffset="282.7"/>
            </svg>
            <div class="content">
                <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                     stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg">
                    <circle cx="12" cy="12" r="4"/>
                    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41
                             M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>
                </svg>
                <div class="value" id="val-solar">-</div>
                <div class="unit">kW</div>
                <div class="label">Solar</div>
                <div class="pct" id="pct-solar">--</div>
            </div>
        </div>

        <!-- Node inferior esquerre: Consum -->
        <div class="node consum" id="node-consum">
            <svg class="ring-svg" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
                <circle class="ring-track" cx="50" cy="50" r="45"/>
                <circle class="ring-progress" cx="50" cy="50" r="45"
                        stroke-dasharray="282.7" stroke-dashoffset="282.7"/>
            </svg>
            <div class="content">
                <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                     stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg">
                    <path d="M3 10.5L12 3l9 7.5"/>
                    <path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5"/>
                </svg>
                <div class="value" id="val-consum">-</div>
                <div class="unit">kW</div>
                <div class="label">Consum</div>
                <div class="pct" id="pct-consum">--</div>
            </div>
        </div>

        <!-- Node inferior dret: Xarxa (balanç importació/exportació) -->
        <div class="node grid" id="node-grid">
            <svg class="ring-svg" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
                <circle class="ring-track" cx="50" cy="50" r="45"/>
                <circle class="ring-progress" cx="50" cy="50" r="45"
                        stroke-dasharray="282.7" stroke-dashoffset="282.7"/>
            </svg>
            <div class="content">
                <svg class="icon" viewBox="0 0 48 48" fill="none" stroke="currentColor"
                     stroke-width="3" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg">
                    <circle cx="24" cy="24" r="4"/>
                    <path d="M19.04 31.48a10 10 0 0 0 9.92 0l6.06 9.2A20 20 0 0 1 24 44a20 20 0 0 1-11.02-3.32l6.06-9.2z"/>
                    <path d="M15.02 24.48l-10.98.66A20 20 0 0 1 4 23.94C4 16.09 8.5 9.29 15.05 6l4.92 9.87a10 10 0 0 0-4.95 8.61z"/>
                    <path d="M28.03 15.87L32.95 6A20 20 0 0 1 44 23.94c0 .4-.01.8-.04 1.2l-10.98-.66a10 10 0 0 0-4.95-8.61z"/>
                </svg>
                <div class="value" id="val-grid">-</div>
                <div class="unit">kW</div>
                <div class="label" id="lbl-grid">Xarxa</div>
                <div class="pct" id="pct-grid">--</div>
            </div>
        </div>
        <!-- Etiquetes de flux (eliminades: s'usa el node Xarxa per mostrar Importació/Exportació) -->
    </div>

    <details class="gauge-settings">
        <summary>Potència màxima dels gauges</summary>
        <div class="gauge-settings-grid">
            <label>Solar (kW)
                <input type="number" data-gauge="solar" min="0.1" step="0.1"
                       inputmode="decimal" value="${this._maxKw.solar}">
            </label>
            <label>Consum (kW)
                <input type="number" data-gauge="consum" min="0.1" step="0.1"
                       inputmode="decimal" value="${this._maxKw.consum}">
            </label>
            <label>Xarxa (kW)
                <input type="number" data-gauge="grid" min="0.1" step="0.1"
                       inputmode="decimal" value="${this._maxKw.grid}">
            </label>
        </div>
    </details>

    <div class="status neutral" id="statusText">Actualitzant dades...</div>
</div>`;

        this.shadowRoot.querySelectorAll('input[data-gauge]').forEach((input) => {
            input.addEventListener('input', () => this._onMaxInput(input));
            input.addEventListener('change', () => this._onMaxChange(input));
        });
    }

    // ==================== HELPERS ====================

    $(id) {
        return this.shadowRoot.querySelector('#' + id);
    }

    // ==================== DATA ====================

    async fetchData() {
        if (!window.apiClient) {
            // La pagina carrega els seus scripts abans que el layout incloga api-client.js,
            // per tornem a intentar fins que el client d'API estigui disponible.
            if (!this._apiRetryCount) this._apiRetryCount = 0;
            this._apiRetryCount++;
            if (this._apiRetryCount <= 20) {  // fins a uns 10s
                setTimeout(() => this.fetchData(), 500);
            } else {
                this._renderEmpty();
            }
            return;
        }

        try {
            const { data } = await window.apiClient.get('/api/dashboard/power/difference');

            const solar = data.assignedGeneration != null ? parseFloat(data.assignedGeneration) : 0;
            const consum = data.totalConsumption != null ? parseFloat(data.totalConsumption) : 0;
            const difference = data.difference != null ? parseFloat(data.difference) : 0;
            // Potencia de xarxa = consum - generacio (negatiu = exportacio, positiu = importacio)
            const grid = -difference;
            const status = data.status || 'balanced';

            this.updateData({ solar, consum, grid, status });
        } catch (error) {
            console.warn('[EnergyCard] Error obtenint dades de balanç:', error.message);
            this._renderEmpty();
        }
    }

    updateData(data) {
        this._data = data;

        const exporting = data.status === 'surplus';   // generacio > consum -> exportacio
        const importing = data.status === 'from_grid'; // consum > generacio -> importacio

        // Valors textuals
        this._setValue('val-solar', data.solar, false);
        this._setValue('val-consum', data.consum, false);
        this._setValue('val-grid', data.grid, true); // amb signe + / -

        // Anells de progrés (percentatge sobre el màxim de cada gauge)
        this._setRing('node-solar', 'pct-solar', data.solar, this._maxKw.solar);
        this._setRing('node-consum', 'pct-consum', data.consum, this._maxKw.consum);
        this._setRing('node-grid', 'pct-grid', Math.abs(data.grid), this._maxKw.grid);

        // Etiqueta dinàmica del node xarxa
        const lblGrid = this.$('lbl-grid');
        if (lblGrid) {
            lblGrid.textContent = importing ? 'Importació' : exporting ? 'Exportació' : 'Xarxa';
        }

        // Fletxes de flux i etiquetes
        const flowSC = this.$('flow-solar-consum');
        const flowSG = this.$('flow-solar-grid');
        const flowGC = this.$('flow-grid-consum');
        const labelExp = this.$('label-export');
        const labelImp = this.$('label-import');

        if (flowSC) flowSC.style.opacity = data.solar > 0 ? '0.55' : '0';

        if (exporting) {
            if (flowSG) flowSG.style.opacity = data.solar > 0 ? '0.55' : '0';
            if (flowGC) flowGC.style.opacity = '0';
            if (labelExp) labelExp.classList.remove('hidden');
            if (labelImp) labelImp.classList.add('hidden');
        } else if (importing) {
            if (flowSG) flowSG.style.opacity = '0';
            if (flowGC) flowGC.style.opacity = '0.55';
            if (labelExp) labelExp.classList.add('hidden');
            if (labelImp) labelImp.classList.remove('hidden');
        } else {
            if (flowSG) flowSG.style.opacity = '0';
            if (flowGC) flowGC.style.opacity = '0';
            if (labelExp) labelExp.classList.add('hidden');
            if (labelImp) labelImp.classList.add('hidden');
        }

        // Text d'estat
        const statusText = this.$('statusText');
        if (statusText) {
            statusText.className = 'status';
            if (exporting) {
                statusText.classList.add('ok');
                statusText.textContent = 'Exportant a la xarxa: ' + Math.abs(data.grid).toFixed(1) + ' kW';
            } else if (importing) {
                statusText.classList.add('warn');
                statusText.textContent = 'Important de la xarxa: ' + data.grid.toFixed(1) + ' kW';
            } else {
                statusText.classList.add('neutral');
                statusText.textContent = 'Balanç neutre (sense flux de xarxa)';
            }
        }
    }

    _renderEmpty() {
        ['val-solar', 'val-consum', 'val-grid'].forEach(id => {
            const el = this.$(id);
            if (el) el.textContent = '-';
        });
        ['pct-solar', 'pct-consum', 'pct-grid'].forEach(id => {
            const el = this.$(id);
            if (el) el.textContent = '--';
        });
        const statusText = this.$('statusText');
        if (statusText) {
            statusText.className = 'status neutral';
            statusText.textContent = 'Sense dades disponibles';
        }
        const flowSC = this.$('flow-solar-consum');
        const flowSG = this.$('flow-solar-grid');
        const flowGC = this.$('flow-grid-consum');
        const labelExp = this.$('label-export');
        const labelImp = this.$('label-import');
        [flowSC, flowSG, flowGC].forEach(el => { if (el) el.style.opacity = '0'; });
        if (labelExp) labelExp.classList.add('hidden');
        if (labelImp) labelImp.classList.add('hidden');
    }

    _setValue(id, value, signed) {
        const el = this.$(id);
        if (!el) return;
        let text;
        if (value == null || Number.isNaN(value)) {
            text = '-';
        } else {
            const num = parseFloat(value);
            if (signed && num > 0) {
                text = '+' + num.toFixed(1);
            } else {
                text = num.toFixed(1);
            }
        }
        el.textContent = text;
    }

    _setRing(nodeId, pctId, value, maxKw) {
        const node = this.$(nodeId);
        if (!node) return;
        const ring = node.querySelector('.ring-progress');
        const pctEl = this.$(pctId);
        const max = Math.max(0.1, Number(maxKw) || 6);
        const num = Number(value);
        const pct = Number.isFinite(num)
            ? Math.min(Math.abs(num) / max, 1)
            : 0;
        if (ring) ring.style.strokeDashoffset = this._CIRCUMFERENCE * (1 - pct);
        if (pctEl) pctEl.textContent = Math.round(pct * 100) + '%';
    }

    // ==================== POLLING ====================

    startPolling() {
        this.stopPolling();
        this._timer = setInterval(this._boundFetch, this._interval);
    }

    stopPolling() {
        if (this._timer) {
            clearInterval(this._timer);
            this._timer = null;
        }
    }

    restartPolling() {
        this.startPolling();
    }

}

// Registrar el component web
customElements.define('energy-card', EnergyCard);

// Exportar per uso en moduls
if (typeof module !== 'undefined' && module.exports) {
    module.exports = EnergyCard;
}
