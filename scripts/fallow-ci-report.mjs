import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const count = value => Number.isSafeInteger(value) && value >= 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha = /^[0-9a-f]{40}$/;
const requiredAttributionCounts = [
  'dead_code_introduced', 'dead_code_inherited',
  'complexity_introduced', 'complexity_inherited', 'complexity_worsened',
  'duplication_introduced', 'duplication_inherited', 'duplication_demoted',
  'invalid_suppression_marker_introduced', 'invalid_suppression_marker_inherited',
  'invalid_threshold_override_introduced', 'invalid_threshold_override_inherited',
  'styling_introduced', 'styling_inherited', 'diff_risk_introduced',
];
const summaryCountFields = [
  'dead_code_findings', 'complexity_findings', 'duplication_clone_groups',
  'invalid_suppression_marker_findings', 'invalid_threshold_override_findings', 'total_findings',
];

function matchesHead(value, head) {
  return typeof value === 'string' && /^[0-9a-f]{7,40}$/.test(value) && head.startsWith(value);
}

function isAudit(report, base, head) {
  if (!report) return false;
  return [
    report.kind === 'audit',
    report.command === 'audit',
    report.protocol_version === 1,
    report.schema_version === 1,
    report.version === '4.0.1',
    ['pass', 'warn', 'fail'].includes(report.verdict),
    count(report.changed_files_count),
    report.base_ref === base,
    matchesHead(report.head_sha, head),
    report.exit_code === (report.verdict === 'fail' ? 1 : 0),
    report.attribution?.gate === 'new-only',
    hasValidSummary(report.summary),
    hasValidTypeAware(report.type_aware),
    hasValidDiagnostics(report.workspace_diagnostics),
  ].every(Boolean);
}

function hasValidAttribution(attribution) {
  if (!record(attribution)) return false;
  return requiredAttributionCounts.every(key => count(attribution[key]));
}

function hasValidSummary(summary) {
  if (!record(summary) || !summaryCountFields.every(key => count(summary[key]))) return false;
  return typeof summary.dead_code_has_errors === 'boolean'
    && (summary.max_cyclomatic === null || count(summary.max_cyclomatic))
    && record(summary.by_rule)
    && Object.values(summary.by_rule).every(count);
}

function hasValidTypeAware(typeAware) {
  return record(typeAware) && typeof typeAware.enabled === 'boolean'
    && (typeAware.version === null || typeof typeAware.version === 'string');
}

function hasValidDiagnostics(diagnostics) {
  return diagnostics === undefined || (Array.isArray(diagnostics) && diagnostics.every(diagnostic =>
    record(diagnostic) && typeof diagnostic.kind === 'string'
    && typeof diagnostic.message === 'string'
    && (diagnostic.path === undefined || typeof diagnostic.path === 'string')
    && (diagnostic.degrades_analysis === undefined || typeof diagnostic.degrades_analysis === 'boolean')));
}

function isGateOutcome(outcome) {
  return record(outcome) && ['pass', 'warn', 'fail', 'skipped'].includes(outcome.status)
    && typeof outcome.enforced === 'boolean';
}

function hasConsistentGates(report, status) {
  const gates = report.gate_outcomes;
  if (!record(gates) || !Object.values(gates).every(isGateOutcome)) return false;
  const verdictGate = gates['audit-verdict'];
  const additionalFailure = Object.entries(gates).some(([key, outcome]) =>
    key !== 'audit-verdict' && ['fail', 'skipped'].includes(outcome.status) && outcome.enforced);
  return [
    status === (report.verdict === 'fail' ? 1 : 0),
    verdictGate?.status === report.verdict,
    verdictGate?.enforced === true,
    !additionalFailure,
  ].every(Boolean);
}

export function classifyAudit(report, status, base, head) {
  const error = reason => ({ label: 'Audit execution error', reason, exit: 2 });
  if (status !== 0 && status !== 1) return error('Fallow exited with status ' + (Number.isSafeInteger(status) ? status : 'unknown') + '.');
  if (!sha.test(base) || !sha.test(head)) return error('Invalid comparison SHA.');
  if (!isAudit(report, base, head)) return error('Invalid or incomplete changed-code audit JSON.');
  if (!hasValidAttribution(report.attribution)) return error('Missing or invalid finding attribution.');
  if (report.changed_files_count === 0 && !hasZeroDelta(report)) {
    return error('Fallow reported a zero-file comparison with nonzero findings or attribution.');
  }
  if (hasDegradedAnalysis(report)) return error('Fallow reported degraded analysis; the audit is unverified.');
  if (!hasConsistentGates(report, status)) return error('Fallow exit status or analysis gates disagree with the audit verdict.');
  return {
    label: { pass: 'Clean', warn: 'Warnings', fail: 'Introduced findings' }[report.verdict],
    reason: { pass: 'No counted findings in the audited scope.', warn: 'Advisory warnings require review.', fail: 'Introduced findings require review (advisory, not a merge gate).' }[report.verdict],
    exit: 0,
    report,
  };
}

const architectureSummaryCounts = [
  'total_findings', 'circular_dependencies', 're_export_cycles', 'package_cycles',
  'boundary_violations', 'boundary_coverage_violations', 'boundary_call_violations', 'policy_violations',
];

function isValidArchitectureSummary(report) {
  const summary = report?.summary;
  return record(summary) && architectureSummaryCounts.every(key => count(summary[key]))
    && record(summary.by_rule) && Object.values(summary.by_rule).every(count)
    && summary.total_findings === report.total_findings;
}

function isValidArchitectureFindings(report) {
  return Array.isArray(report?.findings) && report.findings.every(finding =>
    record(finding) && typeof finding.rule === 'string'
    && record(finding.location) && typeof finding.location.path === 'string')
    && report.findings.length === report.total_findings;
}

function hasAdvisoryArchitectureGate(report) {
  const gates = report?.gate_outcomes;
  return record(gates)
    && Object.values(gates).every(isGateOutcome)
    && gates['error-severity-findings']?.enforced === false;
}

function hasArchitectureEnvelope(report) {
  return report?.kind === 'architecture' && report.protocol_version === 1
    && report.schema_version === 1 && report.version === '4.0.1' && report.exit_code === 0;
}

function isArchitectureReport(report) {
  return hasArchitectureEnvelope(report)
    && isValidArchitectureSummary(report)
    && isValidArchitectureFindings(report)
    && hasAdvisoryArchitectureGate(report)
    && hasValidTypeAware(report.type_aware)
    && Array.isArray(report.workspace_diagnostics)
    && hasValidDiagnostics(report.workspace_diagnostics);
}

export function classifyArchitecture(report, status) {
  const error = reason => ({ label: 'Architecture audit execution error', reason, exit: 2 });
  if (status !== 0) return error('Fallow architecture exited with status ' + (Number.isSafeInteger(status) ? status : 'unknown') + '.');
  if (!isArchitectureReport(report)) return error('Invalid or incomplete v4 architecture JSON.');
  if (hasDegradedAnalysis(report)) return error('Fallow architecture reported degraded analysis; the audit is unverified.');
  return {
    label: report.total_findings === 0 ? 'Clean' : 'Findings',
    reason: report.total_findings === 0
      ? 'No architecture findings in the audited UI scope.'
      : 'Architecture findings require review (advisory).',
    exit: 0, report,
  };
}

function hasZeroDelta(report) {
  return report.summary.total_findings === 0
    && report.summary.dead_code_has_errors === false
    && report.summary.max_cyclomatic === null
    && Object.keys(report.summary.by_rule).length === 0
    && summaryCountFields.every(key => report.summary[key] === 0)
    && requiredAttributionCounts.every(key => report.attribution[key] === 0);
}

const list = value => Array.isArray(value) ? value : [];

function hasDegradedAnalysis(report) {
  return list(report.workspace_diagnostics)
    .some(diagnostic => diagnostic?.degrades_analysis === true);
}
const maxExamples = 10;
const maxArtifactFindings = 200;
const attributionCounts = requiredAttributionCounts;
const complexityRules = new Set([
  'high-cyclomatic-complexity', 'high-cognitive-complexity', 'high-crap-score', 'long-file',
]);

// Encode punctuation/control characters rather than letting PR-controlled
// identifiers inject Markdown or workflow commands.
function displayIdentifier(value) {
  if (typeof value !== 'string' || !value) return 'unknown';
  return value.slice(0, 160).replace(/[^A-Za-z0-9_./ -]/gu,
    character => '\\u{' + character.codePointAt(0).toString(16) + '}');
}

function location(file, line) {
  return { path: displayIdentifier(file), line: count(line) ? line : null };
}

function formatLocation({ path, line }) {
  return '`' + path + (line === null ? '' : ':' + line) + '`';
}

function isIntroduced(details) {
  return details.introduced === true || details.attribution === 'introduced';
}

function isIntroducedComplexity(details) {
  return isIntroduced(details) || details.attribution === 'worsened';
}

function complexityLocation(finding, details) {
  const foundLocation = record(finding.location) ? finding.location : {};
  return location(foundLocation.path ?? details.path, foundLocation.line ?? details.line);
}

function complexityIdentity(finding) {
  const details = record(finding?.details) ? finding.details : null;
  if (!details || !complexityRules.has(finding?.rule) || !isIntroducedComplexity(details)) return null;
  const rule = finding.rule;
  const attribution = details.attribution;
  return {
    kind: 'complexity',
    attribution: attribution === 'worsened' ? 'worsened' : 'introduced',
    name: displayIdentifier(details.name ?? rule),
    ...complexityLocation(finding, details),
  };
}

function* complexityIdentities(report) {
  for (const finding of list(report.health?.findings)) {
    const identity = complexityIdentity(finding);
    if (identity) yield identity;
  }
}

function instanceLocation(instance) {
  const file = instance?.file ?? instance?.path;
  if (typeof file !== 'string') return null;
  return location(file, instance.start_line ?? instance.line);
}

function duplicationLocations(finding, details) {
  const instances = list(details.instances ?? finding.instances);
  const locations = instances.map(instanceLocation).filter(Boolean).slice(0, 2);
  if (locations.length) return locations;
  const fallback = record(finding.location) ? finding.location : {};
  return typeof fallback.path === 'string' ? [location(fallback.path, fallback.line)] : [];
}

function duplicationIdentity(finding) {
  const details = record(finding?.details) ? finding.details : {};
  if (!isIntroduced(details)) return null;
  const locations = duplicationLocations(finding, details);
  return locations.length ? { kind: 'duplication', attribution: 'introduced', locations } : null;
}

function* duplicationIdentities(report) {
  for (const finding of list(report.duplication?.findings)) {
    const identity = duplicationIdentity(finding);
    if (identity) yield identity;
  }
}

function deadCodeDetails(issue) {
  if (record(issue?.details)) return issue.details;
  return record(issue?.detail) ? issue.detail : {};
}

function deadCodeIdentity(issue) {
  const details = deadCodeDetails(issue);
  if (details.introduced !== true && details.attribution !== 'introduced') return null;
  const path = details.path ?? issue.location?.path ?? list(details.files)[0];
  if (typeof path !== 'string') return null;
  return {
    kind: 'dead_code', attribution: 'introduced',
    rule: displayIdentifier(issue.rule), ...location(path, details.line ?? issue.location?.line),
  };
}

function* deadCodeIdentities(report) {
  const issues = [...list(report.dead_code?.findings), ...list(report.architecture?.findings)];
  for (const issue of issues) {
    const identity = deadCodeIdentity(issue);
    if (identity) yield identity;
  }
}

function* findingIdentities(report) {
  yield* complexityIdentities(report);
  yield* duplicationIdentities(report);
  yield* deadCodeIdentities(report);
}

function formatFinding(finding) {
  switch (finding.kind) {
    case 'complexity':
      return (finding.attribution === 'worsened' ? 'Worsened' : 'Introduced')
        + ' complexity: ' + formatLocation(finding) + ' — `' + finding.name + '`';
    case 'duplication':
      return 'Introduced duplication: ' + finding.locations.map(formatLocation).join(' and ');
    case 'dead_code':
      return 'Introduced dead code (`' + finding.rule + '`): ' + formatLocation(finding);
  }
}

// Produce bounded summary projections without exposing fragments or diagnostics.
export function artifactReport(result, base, head) {
  const { report } = result;
  if (!report) throw new Error('Cannot retain an invalid audit.');
  const findings = [];
  let truncated = false;
  for (const finding of findingIdentities(report)) {
    if (findings.length === maxArtifactFindings) {
      truncated = true;
      break;
    }
    findings.push(finding);
  }
  return {
    kind: 'fallow-ci-audit-summary', schema_version: 1,
    source_protocol_version: report.protocol_version,
    source_schema_version: report.schema_version,
    fallow_version: report.version,
    verdict: report.verdict, base_ref: base, head_sha: head,
    changed_files_count: report.changed_files_count,
    attribution: Object.fromEntries(attributionCounts.filter(key => count(report.attribution[key]))
      .map(key => [key, report.attribution[key]])),
    findings, findings_truncated: truncated,
  };
}

const attributionRows = [
  ['dead_code', 'Dead code'], ['complexity', 'Complexity'],
  ['duplication', 'Duplication'], ['styling', 'Styling'],
  ['invalid_suppression_marker', 'Invalid suppression markers'],
  ['invalid_threshold_override', 'Invalid threshold overrides'],
];

function appendAttributionTable(lines, report) {
  lines.push('', 'Changed files: ' + report.changed_files_count, '',
    '| Analysis | Introduced | Inherited |', '| --- | ---: | ---: |');
  for (const [key, label] of attributionRows) {
    const introduced = report.attribution[key + '_introduced'];
    const inherited = report.attribution[key + '_inherited'];
    lines.push('| ' + label + ' | ' + introduced + ' | ' + inherited + ' |');
  }
}

function appendFindingExamples(lines, report) {
  const examples = [];
  for (const finding of findingIdentities(report)) {
    if (examples.length === maxExamples) break;
    examples.push('- ' + formatFinding(finding));
  }
  if (examples.length) lines.push('', 'Examples of introduced or worsened findings (up to 10):', '', ...examples);
}

function appendAuditDetails(lines, report) {
  appendAttributionTable(lines, report);
  if (count(report.attribution.complexity_worsened)) {
    lines.push('', 'Worsened complexity: ' + report.attribution.complexity_worsened);
  }
  if (report.attribution.diff_risk_introduced > 0) {
    lines.push('', 'Introduced diff risks: ' + report.attribution.diff_risk_introduced);
  }
  appendFindingExamples(lines, report);
  lines.push('', 'See the raw CI artifact for all findings and full attribution; inherited debt is not a merge gate.');
}

export function summarize(result) {
  const lines = ['## Fallow: ' + result.label, '', result.reason];
  if (result.report) appendAuditDetails(lines, result.report);
  return lines.join('\n') + '\n';
}

export function summarizeArchitecture(result) {
  const lines = ['## Fallow architecture: ' + result.label, '', result.reason];
  if (result.report) {
    const { summary } = result.report;
    lines.push('', 'Findings: ' + summary.total_findings,
      '', '| Analysis | Count |', '| --- | ---: |');
    for (const [key, label] of [
      ['circular_dependencies', 'Circular dependencies'], ['re_export_cycles', 'Re-export cycles'],
      ['package_cycles', 'Package cycles'], ['boundary_violations', 'Boundary violations'],
      ['boundary_coverage_violations', 'Boundary coverage violations'],
      ['boundary_call_violations', 'Boundary call violations'], ['policy_violations', 'Policy violations'],
    ]) lines.push('| ' + label + ' | ' + summary[key] + ' |');
    lines.push('', 'See the raw architecture artifact for full findings and attribution.');
  }
  return lines.join('\n') + '\n';
}

function hasUniqueHead(prefix, expected) {
  try {
    // Fallow 4.0.1 emits an abbreviated SHA. Require it to identify exactly
    // the checked-out commit, not merely share a textual prefix with the head.
    const matches = execFileSync('git', ['rev-parse', '--disambiguate=' + prefix],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return matches === expected;
  } catch {
    return false;
  }
}

function logSummary(summary) {
  console.log(summary);
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  try {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  } catch {
    console.log('::warning::Could not write Fallow job summary; verdict preserved in the audit log.');
  }
}

function logProtected(value) {
  // Disable workflow commands for PR-controlled paths/messages in raw output.
  const token = randomUUID();
  console.log('::stop-commands::' + token);
  try {
    console.log(value);
  } finally {
    console.log('::' + token + '::');
  }
}

function validatedResult(file, status, base, head) {
  let report;
  try { report = JSON.parse(readFileSync(file, 'utf8')); } catch { /* classify incomplete output */ }
  const result = classifyAudit(report, /^\d+$/.test(status ?? '') ? Number(status) : 2, base, head);
  const provenanceError = auditProvenanceError(result, base, head);
  return provenanceError ? errorResult(provenanceError) : result;
}

function auditProvenanceError(result, base, head) {
  if (!result.report) return null;
  const checks = [
    [hasUniqueHead(result.report.head_sha, head), 'Reported head SHA does not uniquely resolve to the expected commit.'],
    [hasUniqueMergeBase(base, head), 'Comparison base is not the unique merge base for the analyzed head.'],
    [isCurrentHead(head), 'Checked-out HEAD does not match the analyzed PR head.'],
  ];
  return checks.find(([valid]) => !valid)?.[1] ?? null;
}

function validatedArchitectureResult(file, status) {
  let report;
  try { report = JSON.parse(readFileSync(file, 'utf8')); } catch { /* classify incomplete output */ }
  return classifyArchitecture(report, /^\d+$/.test(status ?? '') ? Number(status) : 2);
}

function hasUniqueMergeBase(expectedBase, head, prBase = process.env.PR_BASE_SHA || expectedBase) {
  try {
    const output = execFileSync('git', ['merge-base', '--all', head, prBase],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return output.split(/\r?\n/).length === 1 && output === expectedBase;
  } catch {
    return false;
  }
}

function isCurrentHead(expected) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === expected;
  } catch {
    return false;
  }
}

function retainArtifact(result, file, artifact) {
  if (!result.report || !artifact) return result;
  try {
    // Retain the exact validated Fallow payload, not a projection. Do not
    // overwrite an existing path that could contain stale or untrusted data.
    writeFileSync(artifact, readFileSync(file), {
      mode: 0o600, flag: 'wx',
    });
    return result;
  } catch {
    return { label: 'Audit execution error', reason: 'Cannot retain validated audit report.', exit: 2 };
  }
}

function retainContext(artifact, base, head, auditResult) {
  if (!artifact) return { label: 'Context artifact skipped', exit: 0 };
  const context = createContext(base, head, auditResult);
  if (!matchesValidatedContext(context, base, head)) {
    return { label: 'Audit execution error', reason: 'PR context does not match the validated audit inputs.', exit: 2 };
  }
  try {
    writeFileSync(artifact, JSON.stringify(context, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    return { label: 'Context retained', exit: 0 };
  } catch {
    return { label: 'Audit execution error', reason: 'Cannot retain validated PR context.', exit: 2 };
  }
}

function createContext(base, head, auditResult) {
  const environment = process.env;
  return {
    kind: 'fallow-ci-context', schema_version: 1,
    pull_request_number: pullRequestNumber(environment.PR_NUMBER),
    pr_base_ref: nullable(environment.PR_BASE_REF),
    pr_base_sha: nullable(environment.PR_BASE_SHA),
    pr_head_ref: nullable(environment.PR_HEAD_REF),
    pr_head_sha: nullable(environment.PR_HEAD_SHA),
    merge_base: base, analyzed_head: head,
    audit_report_base: auditResult.report?.base_ref ?? null,
    audit_report_head: auditResult.report?.head_sha ?? null,
    architecture_scope: 'ui', fallow_version: auditResult.report?.version ?? null,
  };
}

function nullable(value) {
  return value === undefined ? null : value;
}

function pullRequestNumber(value) {
  return /^\d+$/.test(value ?? '') ? Number(value) : null;
}

function matchesValidatedContext(context, base, head) {
  return [
    sha.test(context.pr_base_sha ?? ''),
    sha.test(context.pr_head_sha ?? ''),
    context.pr_head_sha === head,
    Boolean(context.pr_base_ref),
    Boolean(context.pr_head_ref),
    context.audit_report_base === base,
    hasUniqueMergeBase(base, head),
  ].every(Boolean);
}

function logDiagnostics(file) {
  if (!file) return true;
  try {
    const diagnostics = readFileSync(file, 'utf8');
    if (diagnostics) logProtected(diagnostics);
    return true;
  } catch {
    return false;
  }
}

function errorResult(reason) {
  return { label: 'Audit execution error', reason, exit: 2 };
}

function parseArguments(args) {
  const [file, status, base, head, artifact, diagnostics, architectureFile, architectureStatus,
    architectureArtifact, architectureDiagnostics, contextArtifact] = args;
  return { file, status, base, head, artifact, diagnostics, architectureFile,
    architectureStatus, architectureArtifact, architectureDiagnostics, contextArtifact };
}

function initialResult(inputs) {
  if (!logDiagnostics(inputs.diagnostics)) return errorResult('Cannot read audit diagnostics.');
  if (inputs.architectureDiagnostics && !logDiagnostics(inputs.architectureDiagnostics)) {
    return errorResult('Cannot read architecture diagnostics.');
  }
  return validatedResult(inputs.file, inputs.status, inputs.base, inputs.head);
}

function retainArchitectureResults(inputs, result) {
  const architecture = validatedArchitectureResult(inputs.architectureFile, inputs.architectureStatus);
  if (!architecture.report) return architecture;
  const auditArtifact = retainArtifact(result, inputs.file, inputs.artifact);
  if (auditArtifact.exit) return auditArtifact;
  const architectureArtifact = retainArtifact(architecture, inputs.architectureFile, inputs.architectureArtifact);
  if (architectureArtifact.exit) return errorResult('Cannot retain validated architecture report.');
  const context = retainContext(inputs.contextArtifact, inputs.base, inputs.head, result);
  return context.exit ? context : { ...result, architecture };
}

function finalizeResult(inputs) {
  const result = initialResult(inputs);
  if (!result.report) return result;
  if (!inputs.architectureFile) return retainArtifact(result, inputs.file, inputs.artifact);
  return retainArchitectureResults(inputs, result);
}

function logResultWarnings(result) {
  if (result.exit) console.log('::error::' + result.reason);
  else if (result.label !== 'Clean') console.log('::warning::Fallow ' + result.label + '. Review the audit report.');
  if (!result.exit && result.architecture?.label === 'Findings') {
    console.log('::warning::Fallow architecture reported findings. Review the raw architecture report.');
  }
}

function writeOutput(result) {
  logSummary(summarize(result));
  if (result.architecture) logSummary(summarizeArchitecture(result.architecture));
  if (result.report) logProtected(JSON.stringify(result.report, null, 2));
  if (result.architecture?.report) logProtected(JSON.stringify(result.architecture.report, null, 2));
  logResultWarnings(result);
}

function main() {
  const inputs = parseArguments(process.argv.slice(2));
  const result = finalizeResult(inputs);
  writeOutput(result);
  process.exitCode = result.exit;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
