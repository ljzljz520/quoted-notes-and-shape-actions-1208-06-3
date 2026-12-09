#!/usr/bin/env node
// Reproducible narration acceptance runner:
//   - deterministic 24-listener, 10-minute stress (P95 last-char -> first-sound)
//   - wall-clock single-core sustainability probe
import { runStressScenario, STRESS_LISTENERS, STRESS_DURATION_MS, STRESS_P95_LIMIT_MS } from '../src/listener-stress.mjs';
import { benchmarkNarrationSustainability } from '../src/narration-bench.mjs';

const stress = runStressScenario();
const bench = benchmarkNarrationSustainability();

console.log('\nCaption narration stress\n');
console.log(`  listeners:                 ${stress.listeners}`);
console.log(`  simulated duration:        ${(stress.durationMs / 60000).toFixed(0)} min (${STRESS_DURATION_MS} ms)`);
console.log(`  captions delivered:        ${stress.deliveries}`);
console.log(`  packet plans alternated:   ${stress.layouts.join(' / ')}`);
console.log(`  last-char -> first-sound:  P50=${stress.latencyP50}ms P95=${stress.latencyP95}ms max=${stress.latencyMax}ms`);
console.log(`  P95 budget:                ${stress.latencyLimitMs}ms -> ${stress.p95Pass ? 'PASS' : 'FAIL'}`);
console.log(`  single-core utilisation:   ${(bench.utilisation * 100).toFixed(3)}% of the ${(bench.simulatedBudgetMs / 60000).toFixed(0)}-min budget`);
console.log(`  sustainable:               ${bench.sustainable ? 'PASS' : 'FAIL'}`);

const ok = stress.p95Pass && stress.listeners === STRESS_LISTENERS && stress.latencyLimitMs === STRESS_P95_LIMIT_MS;
process.exit(ok ? 0 : 1);
