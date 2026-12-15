import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, existsSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildRuntimeConfig } from './build-runtime-config.mjs';

// dist/ is authored source and contains a legacy catalog export. Never publish
// the whole directory: static cost/stock data cannot be protected by RLS.
export const PUBLIC_FILES = Object.freeze(['index.html', 'about.html', 'styles.css', 'app.js', 'auth.js', 'navigation-policy.js',
  'order-request-recovery.js', 'core-service.js', 'core-ui.js', 'sis-catalog-model.js', 'sis-import-ui.js', 'core-catalog-service.js', 'core-catalog-ui.js', 'core-inventory-service.js', 'core-inventory-ui.js', 'core-finance-service.js', 'core-finance-ui.js', 'order-workflow-service.js', 'order-workflow-ui.js', 'sales-workspace-service.js', 'sales-workspace-ui.js', 'sales-dashboard-service.js', 'sales-dashboard-ui.js', 'erp-profit-service.js', 'erp-profit-ui.js', 'messenger-sales-ui.js', 'marketing-hub-ui.js', 'settings-ui.js', 'social-service.js', 'social.js', 'agent-service.js', 'agent-ui.js', 'agent.css', 'report-model.js', 'product-order-report.js', 'report-weekly-comparison.js', 'report-excel-import.js', 'report-meeting-export.js', 'report-service.js', 'report-ui.js', 'report-statistics-model.js', 'report-insights-core.js', 'report-insights.js', 'report-statistics.js', 'report-export.js', 'report-export-xlsx.min.js', 'report-export-pdf.min.js', 'report-export-pdf-fonts.js', 'report-export-pptx.min.js', 'reports.css', 'employee-social-model.js', 'employee-social-service.js', 'employee-social-ui.js', 'employee-social.css', 'settings-permissions.js', 'settings-permissions.css', 'sis-model.js', 'sis-ui.js', 'sis.css', 'boost-model.js', 'boost-service.js', 'boost-ui.js', 'boost.css', 'marketing-model.js', 'marketing-service.js', 'marketing-ui.js', 'marketing-report.js', 'marketing.css', 'favicon.svg', 'runtime-config.js']);
export function buildDeployment({ rootDirectory = resolve(import.meta.dirname, '..'), env = process.env } = {}) {
  const root = resolve(rootDirectory), output = join(root, 'build');
  const runtime = buildRuntimeConfig({ rootDirectory: root, env });
  const stage = mkdtempSync(join(root, '.build-stage-'));
  try {
    for (const file of PUBLIC_FILES) cpSync(join(root, 'dist', file), join(stage, file), { errorOnExist: true });
    cpSync(join(root, 'dist/assets'), join(stage, 'assets'), { recursive: true, errorOnExist: true });
    // Only this fixed output directory is replaced; authored source and legacy
    // catalog are preserved. Build never accesses a database or Auth endpoint.
    if (dirname(output) !== root) throw new Error('Build output escaped project.');
    if (existsSync(output)) rmSync(output, { recursive: true, force: true });
    try { renameSync(stage, output); }
    catch (error) {
      // Windows app-container temp paths can reject an otherwise valid
      // same-volume directory rename with UNKNOWN/EPERM while individual file
      // operations remain available. Vercel/Linux keeps the atomic rename;
      // the bounded fallback still copies only the curated stage directory.
      if (process.platform !== 'win32' || !['UNKNOWN', 'EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) throw error;
      mkdirSync(output);
      cpSync(stage, output, { recursive: true, errorOnExist: true });
      rmSync(stage, { recursive: true, force: true });
    }
    return { outputDirectory: 'build', publicFiles: [...PUBLIC_FILES], legacyCatalogPublished: false,
      publicRuntime: { supabaseOrigin: runtime.url, uiMode: runtime.uiMode, phase9Review: runtime.phase9Messaging === true } };
  } finally {
    if (existsSync(stage)) rmSync(stage, { recursive: true, force: true });
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { const result = buildDeployment(); console.log(JSON.stringify(result)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
