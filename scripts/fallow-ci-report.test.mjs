import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactReport, classifyArchitecture, classifyAudit, summarize, summarizeArchitecture } from './fallow-ci-report.mjs';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const attribution = (verdict = 'pass') => ({
  gate: 'new-only', worsened: 'warn',
  dead_code_introduced: verdict === 'fail' ? 1 : 0, dead_code_inherited: 12,
  complexity_introduced: verdict === 'warn' ? 1 : 0, complexity_inherited: 3,
  complexity_worsened: verdict === 'warn' ? 1 : 0,
  duplication_introduced: 0, duplication_inherited: 5, duplication_demoted: 0,
  invalid_suppression_marker_introduced: 0, invalid_suppression_marker_inherited: 0,
  invalid_threshold_override_introduced: 0, invalid_threshold_override_inherited: 0,
  styling_introduced: 0, styling_inherited: 0, diff_risk_introduced: 0,
});
const sample = verdict => {
  const deadCode = verdict === 'fail';
  const complexity = verdict === 'warn';
  const total = Number(deadCode) + Number(complexity);
  return {
    kind: 'audit', protocol_version: 1, schema_version: 1, version: '4.0.1',
    command: 'audit', verdict, exit_code: verdict === 'fail' ? 1 : 0,
    changed_files_count: 2, base_ref: base, head_sha: head.slice(0, 7),
    summary: {
      dead_code_findings: Number(deadCode), dead_code_has_errors: deadCode,
      complexity_findings: Number(complexity), max_cyclomatic: complexity ? 21 : null,
      duplication_clone_groups: 0, invalid_suppression_marker_findings: 0,
      invalid_threshold_override_findings: 0, by_rule: {}, total_findings: total,
    },
    attribution: attribution(verdict),
    gate_outcomes: { 'audit-verdict': { status: verdict, enforced: true } },
    type_aware: { enabled: false, version: null },
  };
};
const architectureSample = findings => ({
  kind: 'architecture', protocol_version: 1, schema_version: 1, version: '4.0.1',
  exit_code: 0, total_findings: findings.length,
  summary: {
    total_findings: findings.length, circular_dependencies: findings.length,
    re_export_cycles: 0, package_cycles: 0, boundary_violations: 0,
    boundary_coverage_violations: 0, boundary_call_violations: 0,
    policy_violations: 0, by_rule: findings.length ? { 'circular-dependency': findings.length } : {},
  },
  gate_outcomes: { 'error-severity-findings': {
    status: findings.length ? 'fail' : 'pass', enforced: false,
    observed: findings.length, threshold_label: 'error',
  } },
  workspace_diagnostics: [], type_aware: { enabled: false, version: null }, findings,
});

test('clean, warnings and introduced findings are distinct advisory outcomes', () => {
  for (const [verdict, status, label] of [['pass', 0, 'Clean'], ['warn', 0, 'Warnings'], ['fail', 1, 'Introduced findings']]) {
    const result = classifyAudit(sample(verdict), status, base, head);
    assert.equal(result.label, label);
    assert.equal(result.exit, 0);
    assert.match(summarize(result), /Dead code \| \d+ \| 12/);
  }
});

test('runner errors, malformed/missing reports and mismatched verdicts fail visibly', () => {
  for (const [report, status, actualBase, actualHead] of [
    [sample('pass'), 2, base, head],
    [sample('pass'), 127, base, head],
    [undefined, 0, base, head],
    [{ verdict: 'pass' }, 0, base, head],
    [{ ...sample('pass'), schema_version: 16 }, 0, base, head],
    [{ ...sample('pass'), protocol_version: 2 }, 0, base, head],
    [{ ...sample('pass'), version: '3.59.1' }, 0, base, head],
    [{ ...sample('pass'), exit_code: 1 }, 0, base, head],
    [{ ...sample('pass'), workspace_diagnostics: 'degraded' }, 0, base, head],
    [{ ...sample('pass'), summary: undefined }, 0, base, head],
    [{ ...sample('pass'), summary: { total_findings: 0 } }, 0, base, head],
    [sample('pass'), 1, base, head],
    [sample('fail'), 0, base, head],
    [sample('pass'), 0, 'c'.repeat(40), head],
    [sample('pass'), 0, base, 'c'.repeat(40)],
    [{ ...sample('pass'), attribution: { gate: 'all' } }, 0, base, head],
    [{ ...sample('pass'), attribution: { gate: 'new-only' } }, 0, base, head],
    [{ ...sample('pass'), attribution: undefined }, 0, base, head],
    [{ ...sample('pass'), attribution: null }, 0, base, head],
    [{ ...sample('pass'), attribution: [] }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: [] }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: null }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: null } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: {} } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: { status: 'mystery', enforced: true } } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: { status: 'pass', enforced: 'false' } } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, parse: { status: 'fail', enforced: true } } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, parse: { status: 'skipped', enforced: true } } }, 0, base, head],
  ]) {
    const result = classifyAudit(report, status, actualBase, actualHead);
    assert.equal(result.exit, 2);
    assert.equal(result.label, 'Audit execution error');
  }
});

test('v4 attribution preserves measured zero styling counts', () => {
  const report = sample('pass');
  assert.match(summarize(classifyAudit(report, 0, base, head)), /Styling \| 0 \| 0/);
  report.attribution.styling_introduced = 0;
  assert.match(summarize(classifyAudit(report, 0, base, head)), /Styling \| 0 \| 0/);
});

test('a real zero-delta v4 report requires explicit zero counts and accepts its absent finding sections', () => {
  const report = sample('pass');
  report.changed_files_count = 0;
  for (const key of Object.keys(report.attribution)) {
    if (key !== 'gate' && key !== 'worsened') report.attribution[key] = 0;
  }
  const result = classifyAudit(report, 0, base, head);
  assert.equal(result.label, 'Clean');
  assert.equal(result.report.summary.total_findings, 0);
  assert.equal(result.report.attribution.dead_code_introduced, 0);
  assert.equal(result.report.attribution.invalid_suppression_marker_introduced, 0);
  report.summary.by_rule['unused-file'] = 1;
  assert.equal(classifyAudit(report, 0, base, head).exit, 2);
});

test('known optional gate statuses permit explicitly unenforced or skipped outcomes', () => {
  const report = sample('pass');
  report.gate_outcomes.extra = { status: 'fail', enforced: false };
  report.gate_outcomes.skipped = { status: 'skipped', enforced: false };
  assert.equal(classifyAudit(report, 0, base, head).label, 'Clean');
});

test('v4 degrading analysis diagnostics fail closed regardless of severity', () => {
  const report = sample('pass');
  report.workspace_diagnostics = [{ path: '.', kind: 'boundaries-not-configured', message: 'informational' }];
  assert.equal(classifyAudit(report, 0, base, head).exit, 0);
  report.workspace_diagnostics.push({
    path: 'ui/app.mts', kind: 'source-parse-degraded', severity: 'info',
    message: 'analysis could not inspect the rest of this file', degrades_analysis: true,
  });
  assert.equal(classifyAudit(report, 0, base, head).exit, 2);
});

test('v4 architecture report-only findings stay advisory and retain their counts', () => {
  const report = architectureSample([{
    rule: 'circular-dependency', finding_id: 'cycle-1',
    location: { path: 'ui/a.mts', line: 4, col: 0 },
    details: { files: ['ui/a.mts', 'ui/b.mts'], introduced: true },
  }]);
  const result = classifyArchitecture(report, 0);
  assert.equal(result.label, 'Findings');
  assert.equal(result.exit, 0);
  assert.match(summarizeArchitecture(result), /Circular dependencies \| 1/);
  assert.equal(classifyArchitecture({ ...report, summary: { total_findings: 1 } }, 0).exit, 2);
  assert.equal(classifyArchitecture({ ...report, workspace_diagnostics: [{
    path: '.', kind: 'source-parse-degraded', message: 'incomplete', severity: 'info', degrades_analysis: true,
  }] }, 0).exit, 2);
});

test('locked v4 config preserves UI scope, threshold defaults, severity and exclusions', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const fallow = fileURLToPath(new URL('../node_modules/fallow/bin/fallow', import.meta.url));
  const run = spawnSync(process.execPath, [fallow, 'config', 'show', '--format', 'json'],
    { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const config = JSON.parse(run.stdout.slice(run.stdout.indexOf('{')));
  assert.deepEqual(config.entry, ['ui/app.mts', 'ui/api-docs.mts', 'ui/sw.js', 'ui/tests/*.test.mts']);
  assert.deepEqual(config.ignorePatterns, ['ui/*.mjs', 'ui/*.css', 'ui/*.html']);
  assert.deepEqual(
    [config.health.maxCyclomatic, config.health.maxCognitive, config.health.maxCrap, config.health.coverage],
    [20, 15, 30, null],
  );
  for (const key of [
    'duplicate-export', 'dynamic-segment-name-conflict', 'high-cognitive-complexity',
    'high-crap-score', 'high-cyclomatic-complexity', 'misconfigured-dependency-override',
    'route-collision', 'unresolved-catalog-reference', 'unresolved-import',
    'unused-class-member', 'unused-enum-member',
  ]) assert.equal(config.rules[key], 'error', key);
  assert.equal(config.rules['unused-dev-dependency'], 'warn');
  assert.equal(config.rules['policy-violation'], 'warn');
  assert.deepEqual(config.security.candidates, ['security-sinks', 'server-leaks']);
  assert.equal(config.duplication.mode, 'exact');
  assert.equal(config.duplication.minTokens, 50);
  assert.equal(config.duplication.minLines, 5);
  assert.equal(config.duplication.tests.ignore, false);
  assert.deepEqual(config.duplication.ignore, ['**/*.test.*', '**/*.spec.*', '**/__tests__/**', '**/__mocks__/**']);
});

test('CLI keeps verdict on summary write failure and isolates raw JSON from workflow commands', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-ci-report-'));
  const script = fileURLToPath(new URL('./fallow-ci-report.mjs', import.meta.url));
  try {
    // Real checkout, so the abbreviated SHA must uniquely resolve.
    const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const path = join(dir, 'audit.json');
    const rawArtifact = join(dir, 'audit-artifact.json');
    const report = { ...sample('pass'), base_ref: currentHead, head_sha: currentHead.slice(0, 7),
      details: '##[error]untrusted diagnostic\n::error::untrusted diagnostic' };
    writeFileSync(path, JSON.stringify(report));
    // A directory cannot be appended to as a file, reliably including as root.
    const run = spawnSync(process.execPath, [script, path, '0', currentHead, currentHead, rawArtifact], {
      encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: dir },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readFileSync(rawArtifact, 'utf8'), readFileSync(path, 'utf8'));
    assert.match(run.stdout, /## Fallow: Clean/);
    assert.match(run.stdout, /::warning::Could not write Fallow job summary/);
    const stop = run.stdout.match(/::stop-commands::([0-9a-f-]+)\n/);
    assert.ok(stop);
    const jsonStart = stop.index + stop[0].length;
    const resume = run.stdout.indexOf('\n::' + stop[1] + '::', jsonStart);
    assert.ok(resume > jsonStart);
    assert.match(run.stdout.slice(jsonStart, resume), /untrusted diagnostic/);

    const error = spawnSync(process.execPath, [script, path, '2', currentHead, currentHead], {
      encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: dir },
    });
    assert.equal(error.status, 2, error.stderr);
    assert.match(error.stdout, /## Fallow: Audit execution error/);
    assert.match(error.stdout, /::error::Fallow exited with status 2/);

    // A matching prefix for a fictitious commit must not be considered valid.
    report.base_ref = base;
    report.head_sha = head.slice(0, 7);
    writeFileSync(path, JSON.stringify(report));
    const unresolved = spawnSync(process.execPath, [script, path, '0', base, head], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: dir } });
    assert.equal(unresolved.status, 2);
    assert.match(unresolved.stdout, /does not uniquely resolve/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test('CLI logs captured tool diagnostics with workflow commands disabled', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-ci-diag-'));
  const script = fileURLToPath(new URL('./fallow-ci-report.mjs', import.meta.url));
  const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const input = join(dir, 'audit.json');
  const output = join(dir, 'artifact.json');
  const diagnostics = join(dir, 'stderr.txt');
  const env = { ...process.env, GITHUB_STEP_SUMMARY: join(dir, 'test-summary.md') };
  try {
    writeFileSync(input, JSON.stringify({ ...sample('pass'), base_ref: currentHead, head_sha: currentHead.slice(0, 7) }));
    writeFileSync(diagnostics, 'some message\n::error::untrusted diagnostic\n');
    const run = spawnSync(process.execPath, [script, input, '0', currentHead, currentHead, output, diagnostics], { encoding: 'utf8', env });
    assert.equal(run.status, 0);
    const stop = run.stdout.match(/::stop-commands::([0-9a-f-]+)\n/);
    assert.ok(stop);
    const diagStart = stop.index + stop[0].length;
    const resume = run.stdout.indexOf('\n::' + stop[1] + '::', diagStart);
    assert.ok(resume > diagStart);
    assert.match(run.stdout.slice(diagStart, resume), /::error::untrusted diagnostic/);
    assert.doesNotMatch(run.stdout.slice(0, stop.index), /::error::untrusted diagnostic/);
    assert.doesNotMatch(run.stdout.slice(resume), /::error::untrusted diagnostic/);
    const missing = spawnSync(process.execPath, [script, input, '0', currentHead, currentHead, join(dir, 'missing-output.json'), join(dir, 'missing-stderr')], { encoding: 'utf8', env });
    assert.equal(missing.status, 2);
    assert.equal(existsSync(join(dir, 'missing-output.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI rejects a PR context whose source head differs from the audited commit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-ci-context-'));
  const script = fileURLToPath(new URL('./fallow-ci-report.mjs', import.meta.url));
  const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const input = join(dir, 'audit.json');
  const architectureInput = join(dir, 'architecture.json');
  const contextArtifact = join(dir, 'context.json');
  const env = {
    ...process.env, PR_NUMBER: '42', PR_BASE_REF: 'main', PR_BASE_SHA: currentHead,
    PR_HEAD_REF: 'topic', PR_HEAD_SHA: 'c'.repeat(40), GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
  };
  try {
    writeFileSync(input, JSON.stringify({ ...sample('pass'), base_ref: currentHead, head_sha: currentHead.slice(0, 7) }));
    writeFileSync(architectureInput, JSON.stringify(architectureSample([])));
    const run = spawnSync(process.execPath, [script, input, '0', currentHead, currentHead,
      join(dir, 'audit-raw.json'), '', architectureInput, '0', join(dir, 'architecture-raw.json'), '', contextArtifact],
    { encoding: 'utf8', env });
    assert.equal(run.status, 2);
    assert.match(run.stdout, /PR context does not match the validated audit inputs/);
    assert.equal(existsSync(contextArtifact), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('structured artifact and examples are bounded, attributed, and command-safe', () => {
  const report = sample('warn');
  report.health = { findings: [
    { rule: 'high-cognitive-complexity', location: { path: 'src/inherited.js', line: 3 }, details: { attribution: 'inherited', name: 'inherited' } },
    { rule: 'high-cognitive-complexity', location: { path: 'src/a.js', line: 4 }, details: { attribution: 'worsened', name: 'f\n::error::bad`', raw: 'SECRET_FRAGMENT' } },
    ...Array.from({ length: 210 }, (_, i) => ({ rule: 'high-cyclomatic-complexity', location: { path: 'src/b.js', line: i + 1 }, details: { attribution: 'introduced', name: 'newFn' + i } })),
  ] };
  report.duplication = { findings: [{ rule: 'introduced-clone-group', details: { attribution: 'introduced', instances: [{ file: 'src/c.js', start_line: 3, fragment: 'SECRET_FRAGMENT' }] } }] };
  report.dead_code = { findings: [{ rule: 'unused-file', details: { path: 'src/unused.js', introduced: true, actions: ['SECRET_FRAGMENT'] }, location: { path: 'src/unused.js' } }] };
  const result = classifyAudit(report, 0, base, head);
  const artifact = artifactReport(result, base, head);
  assert.equal(artifact.head_sha, head);
  assert.equal(artifact.fallow_version, '4.0.1');
  assert.equal(artifact.verdict, 'warn');
  assert.equal(artifact.findings.length, 200);
  assert.equal(artifact.findings_truncated, true);
  assert.equal(artifact.findings[0].attribution, 'worsened');
  assert.equal(artifact.findings[0].path, 'src/a.js');
  assert.doesNotMatch(JSON.stringify(artifact), /SECRET_FRAGMENT|::error::|src\/inherited/);
  const summary = summarize(result);
  assert.equal(summary.match(/^- (?:Worsened|Introduced) complexity:/gm).length, 10);
  assert.doesNotMatch(summary, /SECRET_FRAGMENT|::error::|src\/inherited/);
});

test('real locked Fallow 4 audits verify zero-delta, changed, warning, finding and execution reports', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-ci-real-'));
  const script = fileURLToPath(new URL('./fallow-ci-report.mjs', import.meta.url));
  const fallow = fileURLToPath(new URL('../node_modules/fallow/bin/fallow', import.meta.url));
  const expectedVersion = JSON.parse(readFileSync(new URL('../node_modules/fallow/package.json', import.meta.url), 'utf8')).version;
  assert.equal(expectedVersion, '4.0.1');
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const path = name => join(dir, name);
  const env = { ...process.env, GITHUB_STEP_SUMMARY: path('summary.md') };
  const existing = [
    'function choose(x) {',
    ...Array.from({ length: 4 }, (_, i) => '  if (x === ' + i + ') return ' + i + ';'),
    '  return -1;',
    '}',
    'console.log(choose(Number(process.argv[2])));',
    '',
  ].join('\n');
  const commit = (name, source) => {
    writeFileSync(path('src/index.js'), source);
    git('add', 'src');
    git('commit', '-m', name);
    return git('rev-parse', 'HEAD');
  };
  const audit = ref => spawnSync(process.execPath,
    [fallow, 'audit', '--base', ref, '--gate', 'new-only', '--format', 'json'], { cwd: dir, encoding: 'utf8', env });
  const runReporter = (input, status, baseRef, headRef, artifact, architectureInput, architectureStatus, architectureArtifact, contextArtifact) => {
    const args = [script, input, String(status), baseRef, headRef, artifact];
    if (architectureInput) args.push('', architectureInput, String(architectureStatus), architectureArtifact, '', contextArtifact ?? '');
    const runEnv = contextArtifact ? {
      ...env, PR_NUMBER: '42', PR_BASE_REF: 'main', PR_BASE_SHA: baseRef,
      PR_HEAD_REF: 'topic', PR_HEAD_SHA: headRef,
    } : env;
    return spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', env: runEnv });
  };
  try {
    git('init', '-q');
    git('config', 'user.email', 'test@example.test');
    git('config', 'user.name', 'Fallow fixture');
    mkdirSync(path('src'));
    mkdirSync(path('node_modules')); // no fixture dependencies
    writeFileSync(path('package.json'), JSON.stringify({ name: 'audit-fixture', private: true, type: 'module', main: 'src/index.js' }));
    writeFileSync(path('.fallowrc.json'), JSON.stringify({ entry: ['src/index.js'], health: { maxCognitive: 3, maxCyclomatic: 3 }, rules: {
      'unused-file': 'error', 'high-cyclomatic-complexity': 'error',
      'high-cognitive-complexity': 'error', 'high-crap-score': 'error',
    } }));
    git('add', 'package.json', '.fallowrc.json');
    const baseRef = commit('base', existing);

    const zeroDelta = audit(baseRef);
    assert.equal(zeroDelta.status, 0, zeroDelta.stderr);
    const zeroReport = JSON.parse(zeroDelta.stdout);
    assert.equal(zeroReport.version, '4.0.1');
    assert.equal(zeroReport.protocol_version, 1);
    assert.equal(zeroReport.schema_version, 1);
    assert.equal(zeroReport.changed_files_count, 0);
    assert.equal(zeroReport.summary.total_findings, 0);
    assert.equal(zeroReport.attribution.dead_code_introduced, 0);
    const zeroInput = path('zero.json');
    const zeroArtifact = path('zero-artifact.json');
    writeFileSync(zeroInput, zeroDelta.stdout);
    assert.equal(runReporter(zeroInput, zeroDelta.status, baseRef, baseRef, zeroArtifact).status, 0);
    assert.equal(readFileSync(zeroArtifact, 'utf8'), zeroDelta.stdout);
    const zeroArchitecture = spawnSync(process.execPath,
      [fallow, 'architecture', 'src', '--base', baseRef, '--report-only', '--format', 'json'],
      { cwd: dir, encoding: 'utf8', env });
    assert.equal(zeroArchitecture.status, 0, zeroArchitecture.stderr);
    const zeroArchitectureReport = JSON.parse(zeroArchitecture.stdout);
    assert.equal(classifyArchitecture(zeroArchitectureReport, zeroArchitecture.status).label, 'Clean');

    const cases = [
      { label: 'clean', expected: 'pass', status: 0, source: existing.replace('console.log', 'console.info') },
      { label: 'warn', expected: 'warn', status: 0, source: existing.replace('  return -1;', '  if (x === 4) return 4;\n  return -1;') },
      { label: 'fail', expected: 'fail', status: 1, source: existing, orphan: true },
      { label: 'cycle', expected: 'fail', status: 1, source: 'import { cycle } from "./cycle.js";\nexport function choose(x) { return x; }\nconsole.log(cycle, choose(1));\n', cycleSource: "import { choose } from './index.js';\nexport const cycle = choose(2);\n" },
    ];
    for (const fixture of cases) {
      git('checkout', '--detach', baseRef);
      if (fixture.orphan) writeFileSync(path('src/unused.js'), 'export const unused = 1;\n');
      if (fixture.cycleSource) writeFileSync(path('src/cycle.js'), fixture.cycleSource);
      const headRef = commit(fixture.label, fixture.source);
      const run = audit(baseRef);
      assert.equal(run.status, fixture.status, run.stderr);
      const report = JSON.parse(run.stdout);
      assert.equal(report.verdict, fixture.expected);
      assert.equal(report.protocol_version, 1);
      assert.equal(report.schema_version, 1);
      assert.equal(report.version, expectedVersion);
      const input = path(fixture.label + '.json');
      const output = path(fixture.label + '-artifact.json');
      writeFileSync(input, run.stdout);
      let architectureReport;
      let architectureStatus;
      let architectureInput;
      let architectureOutput;
      let contextOutput;
      if (fixture.cycleSource) {
        const architectureRun = spawnSync(process.execPath,
          [fallow, 'architecture', 'src', '--base', baseRef, '--report-only', '--format', 'json'],
          { cwd: dir, encoding: 'utf8', env });
        architectureStatus = architectureRun.status;
        architectureReport = JSON.parse(architectureRun.stdout);
        assert.equal(architectureStatus, 0, architectureRun.stderr);
        assert.ok(architectureReport.summary.circular_dependencies > 0);
        architectureInput = path('architecture.json');
        architectureOutput = path('architecture-artifact.json');
        contextOutput = path('context.json');
        writeFileSync(architectureInput, architectureRun.stdout);
      }
      const classified = runReporter(input, run.status, baseRef, headRef, output,
        architectureInput, architectureStatus, architectureOutput, contextOutput);
      assert.equal(classified.status, 0, classified.stderr);
      const retained = JSON.parse(readFileSync(output, 'utf8'));
      assert.equal(retained.verdict, fixture.expected);
      assert.equal(retained.base_ref, baseRef);
      assert.equal(retained.head_sha, report.head_sha);
      assert.equal(readFileSync(output, 'utf8'), run.stdout);
      assert.equal(retained.protocol_version, 1);
      assert.equal(retained.schema_version, 1);
      if (fixture.expected === 'warn') assert.ok(retained.health.findings.some(finding => finding.details.attribution === 'worsened' && finding.details.name === 'choose'));
      if (fixture.orphan) assert.ok(retained.dead_code.findings.some(finding => finding.details.path === 'src/unused.js' && finding.details.introduced));
      if (fixture.cycleSource) {
        const retainedArchitecture = JSON.parse(readFileSync(architectureOutput, 'utf8'));
        const context = JSON.parse(readFileSync(contextOutput, 'utf8'));
        assert.equal(retainedArchitecture.kind, 'architecture');
        assert.equal(retainedArchitecture.total_findings, architectureReport.total_findings);
        assert.equal(readFileSync(architectureOutput, 'utf8'), readFileSync(architectureInput, 'utf8'));
        assert.equal(context.pr_base_sha, baseRef);
        assert.equal(context.pr_head_sha, headRef);
        assert.equal(context.merge_base, baseRef);
        assert.equal(context.analyzed_head, headRef);
      }
      // Retention errors fail even when the underlying audit is valid.
      assert.equal(runReporter(input, run.status, baseRef, headRef, output).status, 2);
    }
    const invalid = audit('not-a-valid-ref');
    assert.equal(invalid.status, 2);
    const malformed = path('malformed.json');
    const invalidArtifact = path('invalid-artifact.json');
    writeFileSync(malformed, '{broken');
    assert.equal(runReporter(malformed, 0, baseRef, git('rev-parse', 'HEAD'), invalidArtifact).status, 2);
    assert.equal(runReporter(malformed, invalid.status, baseRef, git('rev-parse', 'HEAD'), invalidArtifact).status, 2);
    assert.equal(existsSync(invalidArtifact), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
