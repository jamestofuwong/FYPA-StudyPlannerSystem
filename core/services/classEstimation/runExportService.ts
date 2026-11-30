// ============================================================
// Writes a saved estimation run to an Excel workbook, which is the form the figures leave the
// system in. 
//
// A projection means nothing months later without the retention rate, the load cap and the new-intake figure behind it, 
// so every workbook carries its own assumptions. Anyone opening the file can see what it was built 
// from without going back to the system.
//
// The style palette is a small deliberate copy of core/services/export/exportService.ts rather than an
// import. That module drives the student report other features depend on, and exporting its private
// helpers to save ten lines of constants is not worth the chance of disturbing it. 
// ============================================================

import * as XLSX from 'xlsx-js-style';
import type { EstimationRunDetail, EstimationRunUnitRecord } from '../../db/repositories/estimationRunRepository';
import { formatTerm } from './academicCalendar';

const hex = (h: string) => ({ rgb: h });
const thin = () => ({ style: 'thin' as const, color: hex('CCCCCC') });
const border = () => ({ top: thin(), bottom: thin(), left: thin(), right: thin() });

function style(background: string, fontOptions: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    fill: { patternType: 'solid', fgColor: hex(background) },
    font: { name: 'Calibri', sz: 11, color: hex('1F1F1F'), ...fontOptions },
    border: border(),
    alignment: { vertical: 'center', wrapText: false },
  };
}

const S = {
  title:   style('1F3864', { bold: true, sz: 13, color: hex('FFFFFF') }),
  header:  style('2E5FAC', { bold: true, color: hex('FFFFFF') }),
  row:     style('FFFFFF'),
  rowAlt:  style('F5F5F5'),
  /** A unit projected to draw nobody, which is a result worth seeing rather than a blank. */
  rowNone: style('FCE4D6'),
  label:   style('D6E4F0', { bold: true }),
  note:    style('FFFFFF', { italic: true, color: hex('595959') }),
  /** A value beside its label: left-aligned, so numbers and text line up in one column. */
  value:   { ...style('FFFFFF'), alignment: { vertical: 'center', horizontal: 'left' } },
  /** A note that runs across the sheet and wraps instead of spilling past its cell. */
  noteWrap: { ...style('FFFFFF', { italic: true, color: hex('595959') }), alignment: { vertical: 'top', wrapText: true } },
};

const SHEETS = {
  projection: 'Projected Enrolment',
  details: 'Run Details',
};

function applyRow(sheet: XLSX.WorkSheet, row: number, columns: number, cellStyle: unknown): void {
  for (let column = 0; column < columns; column++) {
    const address = XLSX.utils.encode_cell({ r: row, c: column });
    if (sheet[address]) (sheet[address] as { s?: unknown }).s = cellStyle;
  }
}

function semesterLabel(run: EstimationRunDetail): string {
  return formatTerm({ year: run.targetYear, semester: run.targetSemester as 1 | 2 });
}

/** Seats as the page shows them: one decimal, blank when there are none. */
const seats = (n: number) => (n > 0.05 ? Number(n.toFixed(1)) : '');

/**
 * The figures, one row per unit, largest first.
 *
 * The breakdown columns are kept rather than collapsed into the headcount. A unit drawing 40 students who
 * must take it is a different staffing proposition from one drawing 40 who might choose it, and only the
 * breakdown tells them apart.
 */
function buildProjectionSheet(run: EstimationRunDetail): XLSX.WorkSheet {
  // Same split as the page. A run saved before free electives were recorded cannot be split, so all its
  // elective shares count as needed and Optional says so.
  const optional = (unit: EstimationRunUnitRecord) => unit.fromFreeElectives ?? 0;
  const rows: unknown[][] = [
    [`Projected enrolment, ${run.course ? `${run.course}, ` : ''}${semesterLabel(run)}`, '', '', '', '', ''],
    ['Unit', 'Unit name', 'Needed to graduate', 'Optional', 'New', 'Headcount'],
  ];

  for (const unit of run.units) {
    rows.push([
      unit.unitCode,
      unit.unitName ?? '',
      seats(unit.fromNamedPicks + unit.fromElectives - optional(unit)),
      unit.fromFreeElectives === undefined ? 'Not recorded' : seats(optional(unit)),
      unit.fromNewIntake || '',
      unit.headcount,
    ]);
  }

  rows.push([]);
  rows.push(['Total', '', '', '', '', run.units.reduce((sum, unit) => sum + unit.headcount, 0)]);
  rows.push([]);
  rows.push(['Needed to graduate: core and major core units students still owe, plus prescribed elective shares. Before the returning rate.']);
  rows.push(['Optional: shares of students who may take the unit as a free elective. Before the returning rate.']);
  rows.push(['New: the new student count, entered manually, placed on the shared units every first-semester student takes.']);

  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet['!cols'] = [{ wch: 14 }, { wch: 42 }, { wch: 20 }, { wch: 13 }, { wch: 8 }, { wch: 12 }];
  sheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 5 } }];

  applyRow(sheet, 0, 6, S.title);
  applyRow(sheet, 1, 6, S.header);

  run.units.forEach((unit, index) => {
    const row = index + 2;
    applyRow(sheet, row, 6, unit.headcount === 0 ? S.rowNone : index % 2 === 0 ? S.row : S.rowAlt);
  });

  const totalRow = run.units.length + 3;
  applyRow(sheet, totalRow, 6, S.label);
  for (let row = totalRow + 2; row <= totalRow + 4; row++) applyRow(sheet, row, 1, S.note);

  return sheet;
}

/** What the figures were built from. Without this sheet the other one is a list of numbers with no meaning. */
function buildDetailsSheet(run: EstimationRunDetail): XLSX.WorkSheet {
  const sourceLabels: Record<string, string> = {
    portal: 'Portal',
    import: 'Manual import',
    mock: 'Test data (not real students)',
    mixed: 'More than one source',
    none: 'No students',
  };

  // Each row is tagged with how it is styled, so a row can be left out without renumbering the styling.
  type Kind = 'title' | 'section' | 'field' | 'note' | 'gap';
  const rows: Array<[Kind, ...unknown[]]> = [
    ['title', 'How this estimate was produced'],
    ['field', 'Course', run.course ?? 'Not recorded'],
    ['field', 'Term', semesterLabel(run)],
    ['field', 'Produced on', run.createdAt.toLocaleString()],
    ...(run.label ? [['field', 'Label', run.label] as [Kind, ...unknown[]]] : []),
    ['gap'],
    ['section', 'Students'],
    ['field', 'Total students', run.studentCount],
    ...(run.commonCoreCount > 0 ? [['field', 'Major not known yet', run.commonCoreCount] as [Kind, ...unknown[]]] : []),
    ['field', 'Imported from', sourceLabels[run.source] ?? run.source],
    ['gap'],
    ['section', 'Assumptions'],
    ['field', 'Assumed to return', `${(run.retentionRate * 100).toFixed(0)}%`],
    ['field', 'New students', run.newIntake],
    ['field', 'Units per student', `up to ${run.loadCap}`],
    ['gap'],
    ['section', 'Notes'],
    ['note', 'Assumed to return applies to current students only. New students are counted in full.'],
    ...(run.commonCoreCount > 0
      ? [['note', 'Major not known yet: these students are early in the course, so only the units every major shares are counted.'] as [Kind, ...unknown[]]]
      : []),
    ['note', 'Elective figures are rough estimates. Check them against real enrolments before setting class sizes.'],
    ['note', "Use these figures to plan staff and rooms, then check them against the first week's real enrolments."],
  ];

  const sheet = XLSX.utils.aoa_to_sheet(rows.map(([, ...cells]) => (cells.length ? cells : [''])));
  sheet['!cols'] = [{ wch: 24 }, { wch: 60 }];
  sheet['!merges'] = [];
  sheet['!rows'] = [];

  rows.forEach(([kind], row) => {
    const span = () => sheet['!merges']!.push({ s: { r: row, c: 0 }, e: { r: row, c: 1 } });
    if (kind === 'title') { span(); applyRow(sheet, row, 1, S.title); }
    if (kind === 'section') { span(); applyRow(sheet, row, 1, S.header); }
    if (kind === 'note') { span(); applyRow(sheet, row, 1, S.noteWrap); sheet['!rows']![row] = { hpt: 30 }; }
    if (kind === 'field') {
      applyRow(sheet, row, 1, S.label);
      const value = sheet[XLSX.utils.encode_cell({ r: row, c: 1 })] as { s?: unknown } | undefined;
      if (value) value.s = S.value;
    }
  });

  return sheet;
}

export function buildRunExport(run: EstimationRunDetail): Buffer {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, buildProjectionSheet(run), SHEETS.projection);
  XLSX.utils.book_append_sheet(workbook, buildDetailsSheet(run), SHEETS.details);
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

/** A filename that says what the file is without needing to be opened. */
export function runExportFilename(run: EstimationRunDetail): string {
  const date = run.createdAt.toISOString().slice(0, 10);
  const label = run.label ? `-${run.label.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}` : '';
  return `class-estimate-${run.targetYear}-S${run.targetSemester}-${date}${label}.xlsx`;
}
