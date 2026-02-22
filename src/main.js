import './style.css';
import * as d3 from 'd3';
import * as topojson from 'topojson-client';
import { COUNTRY_DATA, GROWTH_HUBS, ISO_NUMERIC } from './data.js';
import { simulate, computeGlobalMetrics } from './simulation.js';

const WORLD_TOPO_URL = 'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json';

// ─── State ───
let currentYear = 2025;
let currentScenario = 'baseline';
let playing = false;
let playInterval = null;
let playSpeed = 1;

let drivers = {
    infrastructure: 50, digital: 55, trade: 50,
    institutional: 45, human_capital: 50, demographic: 50,
};

let policies = {
    education: false, broadband: false, trade_agreements: false,
    climate: false, governance: false,
};

// ─── Color Scale ───
const povertyColor = d3.scaleLinear()
    .domain([0, 5, 15, 30, 45, 60, 80])
    .range(['#10b981', '#22d3ee', '#a3e635', '#eab308', '#f97316', '#ef4444', '#7f1d1d'])
    .clamp(true);

const hubColors = { core: '#22d3ee', regional: '#f59e0b', emerging: '#f472b6' };

// ─── Numeric ID to ISO A3 reverse lookup ───
const numericToISO = {};
for (const [iso, num] of Object.entries(ISO_NUMERIC)) {
    numericToISO[num] = iso;
    numericToISO[parseInt(num)] = iso;
}

// ─── Init ───
async function init() {
    const loadingEl = document.getElementById('loading');

    try {
        const worldTopo = await d3.json(WORLD_TOPO_URL);
        const countries = topojson.feature(worldTopo, worldTopo.objects.countries);

        renderMap(countries);
        setupControls();
        updateSimulation();

        loadingEl.classList.add('hidden');
        setTimeout(() => loadingEl.remove(), 500);
    } catch (err) {
        console.error('Init failed:', err);
        loadingEl.querySelector('p').textContent = 'Failed to load. Please refresh.';
    }
}

// ─── Map ───
let projection, path, svg, g, countryPaths, tooltipEl;

function renderMap(countries) {
    const container = document.getElementById('map-panel');
    const { width, height } = container.getBoundingClientRect();

    svg = d3.select('#world-map')
        .attr('viewBox', `0 0 ${width} ${height}`)
        .attr('preserveAspectRatio', 'xMidYMid meet');

    // Defs for glow filter
    const defs = svg.append('defs');
    const filter = defs.append('filter').attr('id', 'glow');
    filter.append('feGaussianBlur').attr('stdDeviation', '4').attr('result', 'coloredBlur');
    const feMerge = filter.append('feMerge');
    feMerge.append('feMergeNode').attr('in', 'coloredBlur');
    feMerge.append('feMergeNode').attr('in', 'SourceGraphic');

    projection = d3.geoNaturalEarth1()
        .fitSize([width - 40, height - 40], countries)
        .translate([width / 2, height / 2]);

    path = d3.geoPath().projection(projection);

    g = svg.append('g');

    // Countries
    countryPaths = g.selectAll('.country')
        .data(countries.features)
        .enter().append('path')
        .attr('class', 'country')
        .attr('d', path)
        .attr('fill', '#1e3a5f')
        .on('mouseover', onCountryHover)
        .on('mousemove', onCountryMove)
        .on('mouseout', onCountryOut);

    // Corridors between hubs
    renderCorridors();

    // Growth hub nodes
    renderHubs();

    // Tooltip
    tooltipEl = d3.select('#map-panel')
        .append('div')
        .attr('class', 'map-tooltip')
        .style('display', 'none');

    // Handle resize
    window.addEventListener('resize', () => {
        const { width: w, height: h } = container.getBoundingClientRect();
        svg.attr('viewBox', `0 0 ${w} ${h}`);
        projection.fitSize([w - 40, h - 40], { type: 'FeatureCollection', features: countryPaths.data() })
            .translate([w / 2, h / 2]);
        countryPaths.attr('d', path);
        g.selectAll('.corridor-line').attr('d', d => {
            const src = projection([d.srcLon, d.srcLat]);
            const tgt = projection([d.tgtLon, d.tgtLat]);
            if (!src || !tgt) return '';
            return `M${src[0]},${src[1]}Q${(src[0] + tgt[0]) / 2},${Math.min(src[1], tgt[1]) - 30},${tgt[0]},${tgt[1]}`;
        });
        g.selectAll('.node-glow, .node-dot').each(function (d) {
            const pos = projection([d.lon, d.lat]);
            if (pos) d3.select(this).attr('cx', pos[0]).attr('cy', pos[1]);
        });
        g.selectAll('.node-label').each(function (d) {
            const pos = projection([d.lon, d.lat]);
            if (pos) d3.select(this).attr('x', pos[0]).attr('y', pos[1] - 14);
        });
    });
}

function renderCorridors() {
    // Create connections between nearby hubs
    const corridors = [];
    const coreHubs = GROWTH_HUBS.filter(h => h.tier === 'core');
    const regionalHubs = GROWTH_HUBS.filter(h => h.tier === 'regional');
    const emergingHubs = GROWTH_HUBS.filter(h => h.tier === 'emerging');

    // Connect core to regional in same region
    for (const core of coreHubs) {
        for (const reg of regionalHubs) {
            if (haversine(core.lat, core.lon, reg.lat, reg.lon) < 6000) {
                corridors.push({ srcLat: core.lat, srcLon: core.lon, tgtLat: reg.lat, tgtLon: reg.lon, strength: 0.8 });
            }
        }
    }
    // Connect regional to emerging in same area
    for (const reg of regionalHubs) {
        for (const em of emergingHubs) {
            if (haversine(reg.lat, reg.lon, em.lat, em.lon) < 4000) {
                corridors.push({ srcLat: reg.lat, srcLon: reg.lon, tgtLat: em.lat, tgtLon: em.lon, strength: 0.4 });
            }
        }
    }

    g.selectAll('.corridor-line')
        .data(corridors)
        .enter().append('path')
        .attr('class', 'corridor-line')
        .attr('d', d => {
            const src = projection([d.srcLon, d.srcLat]);
            const tgt = projection([d.tgtLon, d.tgtLat]);
            if (!src || !tgt) return '';
            return `M${src[0]},${src[1]}Q${(src[0] + tgt[0]) / 2},${Math.min(src[1], tgt[1]) - 30},${tgt[0]},${tgt[1]}`;
        })
        .attr('stroke', d => d.strength > 0.5 ? 'rgba(34,211,238,0.25)' : 'rgba(34,211,238,0.12)')
        .attr('stroke-width', d => d.strength > 0.5 ? 1.5 : 1)
        .attr('stroke-dasharray', d => d.strength > 0.5 ? 'none' : '4,3');
}

function renderHubs() {
    const hubData = GROWTH_HUBS.map(h => ({
        ...h,
        pos: projection([h.lon, h.lat]),
    })).filter(h => h.pos);

    // Glow
    g.selectAll('.node-glow')
        .data(hubData)
        .enter().append('circle')
        .attr('class', 'node-glow')
        .attr('cx', d => d.pos[0])
        .attr('cy', d => d.pos[1])
        .attr('r', d => d.tier === 'core' ? 12 : d.tier === 'regional' ? 9 : 6)
        .attr('fill', d => hubColors[d.tier])
        .attr('opacity', 0.25)
        .attr('filter', 'url(#glow)');

    // Dots
    g.selectAll('.node-dot')
        .data(hubData)
        .enter().append('circle')
        .attr('class', 'node-dot')
        .attr('cx', d => d.pos[0])
        .attr('cy', d => d.pos[1])
        .attr('r', d => d.tier === 'core' ? 5 : d.tier === 'regional' ? 4 : 3)
        .attr('fill', d => hubColors[d.tier])
        .attr('stroke', '#0a1628')
        .attr('stroke-width', 1);

    // Labels
    g.selectAll('.node-label')
        .data(hubData)
        .enter().append('text')
        .attr('class', 'node-label')
        .attr('x', d => d.pos[0])
        .attr('y', d => d.pos[1] - 14)
        .attr('text-anchor', 'middle')
        .text(d => d.name);
}

function haversine(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ─── Tooltip ───
function onCountryHover(event, d) {
    const numId = String(d.id);
    const iso = numericToISO[numId] || numericToISO[parseInt(numId)];
    if (!iso) return;

    const simData = simulate(currentYear, currentScenario, drivers, policies);
    const c = simData[iso];
    if (!c) return;

    tooltipEl.style('display', 'block')
        .html(`
      <h4>${c.name}</h4>
      <div class="tt-row"><span class="tt-label">Extreme Poverty</span><span class="tt-value">${c.extreme.toFixed(1)}%</span></div>
      <div class="tt-row"><span class="tt-label">Moderate Poverty</span><span class="tt-value">${c.moderate.toFixed(1)}%</span></div>
      <div class="tt-row"><span class="tt-label">GDP/cap (PPP)</span><span class="tt-value">$${c.gdp.toLocaleString()}</span></div>
      <div class="tt-row"><span class="tt-label">Gini</span><span class="tt-value">${c.gini}</span></div>
      <div class="tt-row"><span class="tt-label">Urbanization</span><span class="tt-value">${c.urban}%</span></div>
    `);
}

function onCountryMove(event) {
    const mapPanel = document.getElementById('map-panel');
    const rect = mapPanel.getBoundingClientRect();
    tooltipEl
        .style('left', `${event.clientX - rect.left + 12}px`)
        .style('top', `${event.clientY - rect.top - 10}px`);
}

function onCountryOut() {
    tooltipEl.style('display', 'none');
}

// ─── Simulation Update ───
function updateSimulation() {
    const simResults = simulate(currentYear, currentScenario, drivers, policies);
    const globals = computeGlobalMetrics(simResults);

    // Update map colors
    countryPaths.attr('fill', d => {
        const numId = String(d.id);
        const iso = numericToISO[numId] || numericToISO[parseInt(numId)];
        if (!iso || !simResults[iso]) return '#1e3a5f';
        const total = simResults[iso].extreme + simResults[iso].moderate;
        return povertyColor(total);
    });

    // Update year display
    document.getElementById('year-display').textContent = currentYear;

    // Update metrics strip
    document.getElementById('metric-extreme').textContent = `${globals.extreme}%`;
    document.getElementById('metric-moderate').textContent = `${globals.moderate}%`;
    document.getElementById('metric-gini').textContent = globals.gini.toFixed(1);
    document.getElementById('metric-gdp').textContent = `$${globals.gdp.toLocaleString()}`;
    document.getElementById('metric-urban').textContent = `${globals.urban}%`;

    // Update structural transformation bar
    document.getElementById('bar-agr').style.width = `${globals.agr}%`;
    document.getElementById('bar-ind').style.width = `${globals.ind}%`;
    document.getElementById('bar-svc').style.width = `${globals.svc}%`;
    document.getElementById('val-agr').textContent = `${globals.agr}%`;
    document.getElementById('val-ind').textContent = `${globals.ind}%`;
    document.getElementById('val-svc').textContent = `${globals.svc}%`;

    // Timeline slider sync
    document.getElementById('timeline-slider').value = currentYear;
}

// ─── Controls Setup ───
function setupControls() {
    // Scenario buttons
    document.querySelectorAll('.scenario-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.scenario-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            currentScenario = btn.dataset.scenario;
            updateSimulation();
        });
    });

    // Driver sliders
    document.querySelectorAll('.driver-slider').forEach(container => {
        const slider = container.querySelector('input[type="range"]');
        const valueEl = container.querySelector('.driver-value');
        const driver = container.dataset.driver;

        slider.addEventListener('input', () => {
            const val = parseInt(slider.value);
            valueEl.textContent = val;
            drivers[driver] = val;
            updateSimulation();
        });
    });

    // Policy toggles
    document.querySelectorAll('.policy-toggle').forEach(container => {
        const checkbox = container.querySelector('input[type="checkbox"]');
        const policy = container.dataset.policy;

        checkbox.addEventListener('change', () => {
            policies[policy] = checkbox.checked;
            updateSimulation();
        });
    });

    // Timeline
    const slider = document.getElementById('timeline-slider');
    slider.addEventListener('input', () => {
        currentYear = parseInt(slider.value);
        updateSimulation();
    });

    // Play button
    const playBtn = document.getElementById('play-btn');
    playBtn.addEventListener('click', togglePlay);

    // Speed buttons
    document.querySelectorAll('.speed-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.speed-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            playSpeed = parseInt(btn.dataset.speed);
            if (playing) {
                clearInterval(playInterval);
                startPlayback();
            }
        });
    });
}

function togglePlay() {
    const playBtn = document.getElementById('play-btn');
    if (playing) {
        playing = false;
        clearInterval(playInterval);
        playBtn.innerHTML = '<span class="play-icon">▶</span> Play';
        playBtn.classList.remove('playing');
    } else {
        if (currentYear >= 2050) currentYear = 2025;
        playing = true;
        playBtn.innerHTML = '<span class="play-icon">⏸</span> Pause';
        playBtn.classList.add('playing');
        startPlayback();
    }
}

function startPlayback() {
    playInterval = setInterval(() => {
        currentYear++;
        if (currentYear > 2050) {
            currentYear = 2050;
            togglePlay();
            return;
        }
        updateSimulation();
    }, 800 / playSpeed);
}

// ─── Launch ───
init();
