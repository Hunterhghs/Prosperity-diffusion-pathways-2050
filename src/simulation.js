import { COUNTRY_DATA } from './data.js';

/**
 * Simulation Engine
 * Computes projected values for any year (2025-2050) given scenario, drivers, and policy settings.
 */

const SCENARIO_MULTIPLIERS = {
    baseline: { growth: 1.0, poverty_reduction: 1.0, gini_change: 1.0 },
    accelerated: { growth: 1.6, poverty_reduction: 1.8, gini_change: 1.3 },
    fragmentation: { growth: 0.5, poverty_reduction: 0.4, gini_change: 0.6 },
};

// Regional growth potential (annual GDP growth rate at baseline)
const REGIONAL_GROWTH = {
    NAM: 0.018, EUR: 0.016, EAP: 0.038, SAS: 0.052, SSA: 0.045, MENA: 0.028, LAC: 0.025,
};

// Driver weights on growth/poverty reduction
const DRIVER_WEIGHTS = {
    infrastructure: { growth: 0.22, poverty: 0.18 },
    digital: { growth: 0.20, poverty: 0.20 },
    trade: { growth: 0.18, poverty: 0.15 },
    institutional: { growth: 0.15, poverty: 0.20 },
    human_capital: { growth: 0.15, poverty: 0.18 },
    demographic: { growth: 0.10, poverty: 0.09 },
};

// Policy intervention effects
const POLICY_EFFECTS = {
    education: { poverty: -0.08, growth: 0.04, gini: -0.04 },
    broadband: { poverty: -0.06, growth: 0.06, gini: -0.02 },
    trade_agreements: { poverty: -0.04, growth: 0.05, gini: 0.01 },
    climate: { poverty: 0.12, growth: -0.08, gini: 0.03 },
    governance: { poverty: -0.10, growth: 0.04, gini: -0.06 },
};

/**
 * Compute a driver multiplier from slider values (0-100).
 * 50 = baseline, <50 = below baseline, >50 = above baseline
 */
function driverMultiplier(drivers) {
    let growthMul = 0;
    let povertyMul = 0;
    for (const [key, value] of Object.entries(drivers)) {
        const w = DRIVER_WEIGHTS[key] || { growth: 0.1, poverty: 0.1 };
        const factor = value / 50; // 1.0 at 50
        growthMul += w.growth * factor;
        povertyMul += w.poverty * factor;
    }
    return { growthMul, povertyMul };
}

/**
 * Compute projected state for all countries at a given year.
 * Returns an object keyed by ISO A3 with projected values.
 */
export function simulate(year, scenario, drivers, policies) {
    const scenarioMul = SCENARIO_MULTIPLIERS[scenario] || SCENARIO_MULTIPLIERS.baseline;
    const { growthMul, povertyMul } = driverMultiplier(drivers);
    const elapsed = year - 2025;
    const results = {};

    // Compute policy adjustments
    let policyPovAdj = 0;
    let policyGrowthAdj = 0;
    let policyGiniAdj = 0;
    for (const [key, active] of Object.entries(policies)) {
        if (active && POLICY_EFFECTS[key]) {
            policyPovAdj += POLICY_EFFECTS[key].poverty;
            policyGrowthAdj += POLICY_EFFECTS[key].growth;
            policyGiniAdj += POLICY_EFFECTS[key].gini;
        }
    }

    for (const [iso, base] of Object.entries(COUNTRY_DATA)) {
        const regionalGrowth = REGIONAL_GROWTH[base.region] || 0.03;

        // GDP projection
        const annualGrowth = regionalGrowth * scenarioMul.growth * growthMul + policyGrowthAdj * 0.01;
        const effectiveGrowth = Math.max(annualGrowth, -0.02); // floor at -2%
        const gdp = base.gdp * Math.pow(1 + effectiveGrowth, elapsed);

        // Poverty reduction (logistic decay)
        const povertyFactor = scenarioMul.poverty_reduction * povertyMul;
        const annualPovReduction = 0.04 * povertyFactor + policyPovAdj * 0.02;

        const extreme = Math.max(0.0, base.extreme * Math.pow(1 - Math.min(annualPovReduction, 0.12), elapsed));
        const moderate = Math.max(0.0, base.moderate * Math.pow(1 - Math.min(annualPovReduction * 0.7, 0.09), elapsed));

        // Gini evolution
        const giniDrift = -0.15 * scenarioMul.gini_change * (povertyMul / 1.0) + policyGiniAdj * 0.5;
        const gini = Math.max(20, Math.min(70, base.gini + giniDrift * elapsed));

        // Urbanization (slow linear increase)
        const urban = Math.min(95, base.urban + 0.35 * elapsed * (base.urban < 50 ? 1.3 : 0.7));

        // Structural transformation (shift from agriculture to services/industry)
        const transformRate = 0.006 * scenarioMul.growth * growthMul;
        const agrShift = Math.max(0, base.agr - base.agr * transformRate * elapsed);
        const svcGain = (base.agr - agrShift) * 0.65;
        const indGain = (base.agr - agrShift) * 0.35;
        const agr = agrShift;
        const ind = base.ind + indGain;
        const svc = base.svc + svcGain;
        // Normalize
        const total = agr + ind + svc;

        results[iso] = {
            ...base,
            extreme: Math.round(extreme * 100) / 100,
            moderate: Math.round(moderate * 100) / 100,
            gini: Math.round(gini * 10) / 10,
            gdp: Math.round(gdp),
            urban: Math.round(urban * 10) / 10,
            agr: Math.round((agr / total) * 100),
            ind: Math.round((ind / total) * 100),
            svc: Math.round((svc / total) * 100),
            totalPoverty: Math.round((extreme + moderate) * 100) / 100,
        };
    }

    return results;
}

/**
 * Compute global aggregates (population-weighted averages).
 */
export function computeGlobalMetrics(simResults) {
    let totalPop = 0;
    let wExtreme = 0, wModerate = 0, wGini = 0, wGdp = 0, wUrban = 0;
    let wAgr = 0, wInd = 0, wSvc = 0;

    for (const d of Object.values(simResults)) {
        const p = d.pop;
        totalPop += p;
        wExtreme += d.extreme * p;
        wModerate += d.moderate * p;
        wGini += d.gini * p;
        wGdp += d.gdp * p;
        wUrban += d.urban * p;
        wAgr += d.agr * p;
        wInd += d.ind * p;
        wSvc += d.svc * p;
    }

    return {
        extreme: Math.round(wExtreme / totalPop * 10) / 10,
        moderate: Math.round(wModerate / totalPop * 10) / 10,
        gini: Math.round(wGini / totalPop * 10) / 10,
        gdp: Math.round(wGdp / totalPop),
        urban: Math.round(wUrban / totalPop * 10) / 10,
        agr: Math.round(wAgr / totalPop),
        ind: Math.round(wInd / totalPop),
        svc: Math.round(wSvc / totalPop),
    };
}
