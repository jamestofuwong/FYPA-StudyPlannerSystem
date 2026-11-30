'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import styles from './page.module.css';
import { useToast } from '../../../components/providers/ToastProvider';
import { useStudentSession } from '../../../components/providers/StudentSessionContext';
import { panelToPath } from '../../../lib/navigation';
import { isMpuUnit } from '../../../lib/mpu';
import MpuToggle from '../../../components/common/MpuToggle';
import UnitLink from '../../../components/common/UnitLink';
import { calendarTermFor } from '../../../../core/services/scheduling/customPlannerScheduler';
import { auditGraduation } from '../../../../core/services/graduation/graduationAudit';
import { deriveSemesterFromMonth } from '../../../../core/services/classEstimation/scrapedStudentMapper';
import { earliestSemesterTerm, intakeFromTermCodes, type TermCodeIntake } from '../../../../core/shared/termCode';

// The fallback first term, written like a term code: the month, then the student's own semester. FEB_S2 is a
// Feb/Mar term that was their Semester 2, so they started the Aug/Sept before it.
type FirstTermCode = 'FEB_S1' | 'SEP_S1' | 'FEB_S2' | 'SEP_S2';
const FIRST_TERM_OPTIONS: Array<[FirstTermCode, string]> = [
  ['FEB_S1', 'Sem 1 (Feb/Mar)'], ['SEP_S1', 'Sem 1 (Aug/Sept)'], ['FEB_S2', 'Sem 2 (Feb/Mar)'], ['SEP_S2', 'Sem 2 (Aug/Sept)'],
];
const intakeLabel = (intake: TermCodeIntake) =>
  `${intake.semester === 1 ? 'Feb/Mar' : 'Aug/Sept'} ${intake.year}${intake.startedPreviousSeptember ? ' (the first semester is missing)' : ''}`;
import { monthsOf } from '../pathway/terms';
import type { ScrapedStudent, ScrapedCourseListItem } from '../../../../core/shared/types/student';

type Enrollment = { EnrollId: number; EnrollmentDesc: string };
import ExportModal from '../../../components/ExportModal';
import type { ExportInput } from '../../../../core/shared/types/export';
import {
  findGradeCreditAnomalies,
  getCompletedUnitCodes,
  isFailingGrade,
  normaliseUnitCode,
  resolveUnitStates,
} from '../../../../core/shared/constants/grades';
import { Badge, InlineCode, ProgressBar, type BadgeClass } from '../../../components/common/Primitives';
import MinorProgressCard from '../../../components/common/MinorProgressCard';
import { PageHeader, StateCard } from '../../../components/common/MeadowBits';
import { useDesign } from '../../../styles/themeProvider';
import { Download, GraduationCap, Info, Lock, Search, TriangleAlert, X } from 'lucide-react';
import { colWidth, fs, labelCase, radius, tracking } from '../../../styles/tokens';


// Main component

export default function DashboardPage() {
  const { showToast } = useToast();
  const [portalSessionStatus, setPortalSessionStatus] = useState<'idle' | 'login-pending' | 'logged-in' | 'login-error'>('idle');
  const [selectedStudentDbId, setSelectedStudentDbId] = useState<number | null>(null);
  const [enrollmentsList, setEnrollmentsList] = useState<Enrollment[]>([]);
  const [studentIdInput, setStudentIdInput] = useState('');
  const {
    scrapedStudent, setScrapedStudent,
    studentLoaded, setStudentLoaded,
    dashboardData, setDashboardData,
    selectedPlannerIdx, setSelectedPlannerIdx,
    manualPlanner, setManualPlanner,
    isImported, setIsImported,
    dataSource, setDataSource,
    customPlan, setCustomPlan,
    customPlanStart, setCustomPlanStart,
    setRetakeUnitCodes,
    setInjectedMinors,
    setPlanUnits,
    setPlanIntakeSemester,
    setPlanCompletedUnits,
    setPlanExtraUnits,
    setPlanElectiveCandidates,
    setPlanRequirements,
    setGeneratedSemesters,
    setIsPlanEdited,
    setRestoredSession,
    handoffArrival, setHandoffArrival,
    showMpu,
  } = useStudentSession();
  const router = useRouter();
  // Meadow re-lays the page out around the advising workflow; classic is unchanged.
  const isMeadow = useDesign() === 'meadow';
  const [openYears, setOpenYears] = useState<Set<string>>(new Set());
  const [internalLoading, setInternalLoading] = useState(false);
  const [scraperApiStatus, setScraperApiStatus] = useState<string>('idle');
  const [showExportModal, setShowExportModal] = useState(false);
  const [enrollmentMode, setEnrollmentMode] = useState<'latest' | 'earliest' | 'mpu'>('latest');
  const [resultTab, setResultTab] = useState<'analytics' | 'graduation' | 'units' | 'pathway'>('analytics');
  const [showPlannerPicker, setShowPlannerPicker] = useState(false);
  const [plannerPickerSearch, setPlannerPickerSearch] = useState('');
  const [allPlanners, setAllPlanners] = useState<any[] | null>(null);
  const [suggestions, setSuggestions] = useState<{ text: string; id: string; name: string; db_id?: number }[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [selectedStudentName, setSelectedStudentName] = useState('');
  const suggestionsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showImportPanel, setShowImportPanel] = useState(false);
  const [importMode, setImportMode] = useState<'xlsx' | 'intake' | 'manual' | 'paste'>('xlsx');
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importFirstTermYear, setImportFirstTermYear] = useState(new Date().getFullYear());
  const [importFirstTerm, setImportFirstTerm] = useState<FirstTermCode>('FEB_S1');
  // Read exactly like a Term column code, so the fallback and the file cannot disagree on what a term means.
  const fallbackIntake = intakeFromTermCodes([`${importFirstTermYear}_${importFirstTerm}`])!;
  const [manualUnits, setManualUnits] = useState<ScrapedCourseListItem[]>([]);
  const [manualUnitForm, setManualUnitForm] = useState({ courseId: '', courseTitle: '', credits: '', grade: '', term: '', status: 'Complete' });
  const [unitSuggestions, setUnitSuggestions] = useState<{ unit_code: string; unit_name: string }[]>([]);
  const [showUnitSuggestions, setShowUnitSuggestions] = useState(false);
  const unitSuggestionsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pasteText, setPasteText] = useState('');
  // REQ-FUN-105: track last scrape error message for retry UI
  const [scraperError, setScraperError] = useState<string | null>(null);

  // REQ-SEC-101: no sessionStorage restore. Student data must live in RAM only
  const [studentCount, setStudentCount] = useState(0);

  // Poll scraper status on mount to reflect portal session state.
  useEffect(() => {
    const poll = async () => {
      const res = await fetch('/api/scraper/status').catch(() => null);
      if (!res?.ok) return;
      const data = await res.json();
      setPortalSessionStatus(data.sessionStatus ?? 'idle');
      setStudentCount(data.studentCount ?? 0);
      setScraperApiStatus((prev) => (prev === 'scraping' || prev === 'pending' ? prev : data.status));
    };
    poll();
    const id = globalThis.setInterval(poll, 2000);
    return () => globalThis.clearInterval(id);
  }, []);

  useEffect(() => {
    setResultTab('analytics');
    const planner = selectedPlannerIdx === -1 ? manualPlanner : dashboardData?.planners?.[selectedPlannerIdx];
    if (!planner?.units) return;
    const keys = new Set<string>(planner.units.map((u: any) => `${u.year_level}-${u.semester}`));
    setOpenYears(keys);
  }, [selectedPlannerIdx, dashboardData, manualPlanner]);

  const loading = internalLoading;
  const isInitializing = false;
  const isScraping = scraperApiStatus === 'scraping';
  const isWaitingForList = false;
  const isLoggedIn = portalSessionStatus === 'logged-in';
  const isLoadingStudentList = isLoggedIn && studentCount === 0;
  const isDisabled = !isLoggedIn || isLoadingStudentList || loading;

  // Fetches degree audit via the portal API pipeline for a given enrollment.
  const fetchViaPortal = async (dbId: number, studentNumber: string, enrollID: number): Promise<ScrapedStudent | null> => {
    const res = await fetch('/api/scraper/portal-fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dbId, enrollID, studentNumber }),
    }).catch(() => null);
    if (!res?.ok) {
      const errBody = await res?.json().catch(() => null);
      const msg = errBody?.error ?? 'Failed to reach portal API.';
      showToast(msg, 'error');
      setScraperError(msg);
      return null;
    }
    const data = await res.json();
    if (!data.ok) {
      const msg = data.error ?? 'Failed to fetch degree audit.';
      showToast(msg, 'error');
      setScraperError(msg);
      return null;
    }
    return data.student as ScrapedStudent;
  };

  // Returns the MPU enrollment if one exists (must include "Mata Pelajaran Umum").
  const getMpuEnrollment = (enrollments: Enrollment[]): Enrollment | null =>
    enrollments.find((e) =>
      e.EnrollmentDesc.toLowerCase().includes('mata pelajaran umum')
    ) ?? null;

  // Returns the primary enrollment for the selected mode.
  // For latest/earliest, MPU enrollments are excluded from comparison.
  const getPrimaryEnrollment = (enrollments: Enrollment[], mode: 'latest' | 'earliest' | 'mpu'): Enrollment | null => {
    if (enrollments.length === 0) return null;
    if (mode === 'mpu') return getMpuEnrollment(enrollments);
    const nonMpu = enrollments.filter((e) =>
      !e.EnrollmentDesc.toLowerCase().includes('mata pelajaran umum')
    );
    if (nonMpu.length === 0) return null;
    if (mode === 'latest')   return nonMpu.reduce((a, b) => a.EnrollId > b.EnrollId ? a : b);
    if (mode === 'earliest') return nonMpu.reduce((a, b) => a.EnrollId < b.EnrollId ? a : b);
    return nonMpu[0];
  };

  // Called after scraping completes, with the mapped student data.
  const fetchDashboardData = async (studentId: string, student: ScrapedStudent, mpuCourseList: any[] = []) => {
    try {
      const allTranscriptRows = [...student.courseList, ...mpuCourseList];
      const completedUnits = getCompletedUnitCodes(allTranscriptRows);

      // Surfaces grade codes outside the 2018 Swinburne scale: a passing grade
      // that earned no credit, or an unknown code that did.
      const gradeAnomalies = findGradeCreditAnomalies(allTranscriptRows);
      if (gradeAnomalies.length > 0) {
        console.warn('Grade/credit anomalies in transcript:', gradeAnomalies);
      }

      // Parse year and semester from the raw portal date string (e.g. "02/2024", "Feb 2024")
      const enrollStr = student.enrollmentDate ?? '';
      const yearMatch = enrollStr.match(/\b(20\d{2})\b/);
      const intakeYear = yearMatch ? parseInt(yearMatch[1], 10) : new Date().getFullYear();
      // enrollmentDate is DD/MM/YYYY, so the second segment is the month
      const monthNumMatch = enrollStr.match(/^\d{1,2}\/(\d{1,2})\//);
      const intakeMonth = monthNumMatch ? parseInt(monthNumMatch[1]) : 1;
      const intakeSemester: 1 | 2 = intakeMonth >= 7 ? 2 : 1;

      const matchRes = await fetch('/api/match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          student: {
            studentID: studentId,
            courseCode: student.course,
            intakeYear,
            intakeSemester,
            completedUnitCodes: completedUnits,
            hasWIL: false,
          },
        }),
      });
      const matchData = await matchRes.json();

      if (!matchData.success) {
        showToast("API Error: Check if server is running", "error");
        return;
      }

      const top3 = matchData.data.rankedPlanners.slice(0, 3);
      if (top3.length === 0) {
        showToast("No matching planner found for this student.", "error");
        return;
      }
      const plannerResponses = await Promise.all(
        top3.map((r: any) => fetch(`/api/planners/${r.plannerID}`))
      );
      const plannerDataArr = await Promise.all(plannerResponses.map((r) => r.json()));

      if (plannerResponses[0].ok) {
        const data = {
          match: matchData.data,
          planners: plannerDataArr,
          completedCodes: completedUnits,
          intakeYear,
          student,
          studentId,
          enrollmentMode,
          mpuCourseList,
        };
        setDashboardData(data);
        setStudentLoaded(true);
        // REQ-SEC-101: student data stays in RAM only, no sessionStorage write
        showToast("Dashboard sync complete!", "success");
      } else {
        showToast("API Error: Check if server is running", "error");
      }
    } catch (error) {
      console.error("Dashboard Fetch Error:", error);
      showToast("Failed to fetch data.", "error");
    }
  };

  // Unit Filtering Logic
  const getUnitsByYearSem = (yearLevel: number, semester: number) => {
    const planner = selectedPlannerIdx === -1 ? manualPlanner : dashboardData?.planners?.[selectedPlannerIdx];
    if (!planner?.units) return [];

    const courseList: any[] = scrapedStudent?.student?.courseList ?? [];
    const mpuCourseList: any[] = dashboardData.mpuCourseList ?? [];

    const gradeMap  = new Map<string, string>(courseList.map((c) => [c.courseId, c.grade]));
    const statusMap = new Map<string, string>(courseList.map((c) => [c.courseId, c.status]));
    const termMap   = new Map<string, string>(courseList.map((c) => [c.courseId, c.term]));

    const mpuGradeMap  = new Map<string, string>(mpuCourseList.map((c) => [c.courseId, c.grade]));
    const mpuStatusMap = new Map<string, string>(mpuCourseList.map((c) => [c.courseId, c.status]));
    const mpuTermMap   = new Map<string, string>(mpuCourseList.map((c) => [c.courseId, c.term]));

    // REQ-FUN-404: build set of all completed (non-failed) unit codes for prerequisite checking
    const completedSet = new Set(
      (dashboardData?.completedCodes ?? []).map((c: string) => c.toUpperCase())
    );

    return planner.units
      .filter((u: any) => u.year_level === yearLevel && u.semester === semester && u.unit !== null)
      .filter((u: any) => showMpu || !isMpuUnit({ category: u.category, code: u.unit?.unit_code }))
      .map((u: any) => {
        // REQ-FUN-404: extract prerequisites from requisite_groups included in planner fetch
        const prerequisites: Array<{ code: string; name: string; met: boolean }> =
          (u.unit?.requisite_groups ?? [])
            .flatMap((rg: any) => rg.conditions ?? [])
            .filter((c: any) => c.type === 'unit' && c.unit && c.requisite_type === 'prerequisite')
            .map((c: any) => ({
              code: c.unit.unit_code,
              name: c.unit.unit_name,
              met: completedSet.has(c.unit.unit_code.toUpperCase()),
            }));
        return {
          code: u.unit.unit_code,
          name: u.unit.unit_name,
          grade:  gradeMap.get(u.unit.unit_code)  ?? mpuGradeMap.get(u.unit.unit_code)  ?? '—',
          term:   termMap.get(u.unit.unit_code)   ?? mpuTermMap.get(u.unit.unit_code)   ?? '—',
          type: u.category.replace('_', ' '),
          // Meadow keeps red for problems, so core units get the same blue as the pathway page.
          typeClass: u.category === 'core' ? (isMeadow ? 'badgeBlue' : 'badgeRed') : 'badgePurple',
          status: statusMap.get(u.unit.unit_code) ?? mpuStatusMap.get(u.unit.unit_code) ?? '—',
          prerequisites,
          hasUnmetPrereqs: prerequisites.some((p) => !p.met),
        };
      });
  };

  // Fetches the MPU enrollment's courseList if one exists and is different from the already-selected enrollment.
  const fetchMpuCourseList = async (dbId: number, studentNumber: string, enrollments: Enrollment[], selectedEnrollId: number): Promise<any[]> => {
    const mpuEnrollment = getMpuEnrollment(enrollments);
    if (!mpuEnrollment || mpuEnrollment.EnrollId === selectedEnrollId) return [];
    const mpuStudent = await fetchViaPortal(dbId, studentNumber, mpuEnrollment.EnrollId);
    return mpuStudent?.courseList ?? [];
  };

  // Portal degree-audit records have no display name or enrolment list.
  // Those come from the student search and enrollment endpoints.
  const annotateScrapedStudent = (
    student: ScrapedStudent,
    enrollments: Enrollment[],
    selected: Enrollment,
    name: string,
  ): ScrapedStudent => ({
    ...student,
    studentName: student.studentName || name || undefined,
    enrollmentOptions: enrollments.map((e) => ({ text: e.EnrollmentDesc })),
    selectedEnrollment: selected.EnrollmentDesc,
  });

  const handleSwitchEnrollment = async (enrollmentText: string) => {
    const id = studentIdInput.trim();
    if (!id || !selectedStudentDbId) return;
    setSuggestions([]);
    setShowSuggestions(false);
    setSelectedStudentName('');
    setStudentLoaded(false);
    setScrapedStudent(null);
    setDashboardData(null);
    setScraperApiStatus('idle');
    setSelectedPlannerIdx(0);
    setManualPlanner(null);
    setShowPlannerPicker(false);
    setInternalLoading(true);
    try {
      const target = enrollmentsList.find((e) => e.EnrollmentDesc === enrollmentText);
      if (!target) { showToast('Enrollment not found.', 'error'); return; }
      const scraped = await fetchViaPortal(selectedStudentDbId, id, target.EnrollId);
      if (!scraped) return;
      const isMpuTarget = target.EnrollmentDesc.toLowerCase().includes('mata pelajaran umum');
      const mpuCourseList = isMpuTarget ? [] : await fetchMpuCourseList(selectedStudentDbId, id, enrollmentsList, target.EnrollId);
      const annotated = annotateScrapedStudent(scraped, enrollmentsList, target, selectedStudentName);
      setScrapedStudent({ student: annotated, studentId: id });
      await fetchDashboardData(id, annotated, mpuCourseList);
    } finally {
      setInternalLoading(false);
    }
  };

  const openPlannerPicker = async () => {
    setShowPlannerPicker((v) => !v);
    if (!allPlanners) {
      const res = await fetch('/api/planners').catch(() => null);
      if (res?.ok) setAllPlanners(await res.json());
    }
  };

  const selectManualPlanner = async (plannerId: string) => {
    const res = await fetch(`/api/planners/${plannerId}`).catch(() => null);
    if (!res?.ok) { showToast('Failed to fetch planner.', 'error'); return; }
    const data = await res.json();
    setManualPlanner(data);
    setSelectedPlannerIdx(-1);
    setShowPlannerPicker(false);
    setPlannerPickerSearch('');
  };

  const toggleYearSem = (key: string) => {
    setOpenYears((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  const handleInputChange = (value: string) => {
    setStudentIdInput(value);
    setSelectedStudentName('');
    setSelectedStudentDbId(null);
    if (suggestionsTimerRef.current) clearTimeout(suggestionsTimerRef.current);
    if (!value.trim() || portalSessionStatus !== 'logged-in') {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }
    suggestionsTimerRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/scraper/portal-students/search?q=${encodeURIComponent(value.trim())}`);
        if (!res.ok) return;
        const data = await res.json();
        const opts = (data.results ?? []).map((r: { student_id: string; name: string; db_id: number }) => ({
          text: r.student_id,
          id:   r.student_id,
          name: r.name,
          db_id: r.db_id,
        }));
        setSuggestions(opts);
        setShowSuggestions(opts.length > 0);
      } catch { /* ignore */ }
    }, 300);
  };

  const handleSelectSuggestion = (id: string, name: string, dbId?: number) => {
    setStudentIdInput(id);
    setSelectedStudentName(name);
    setSelectedStudentDbId(dbId ?? null);
    setSuggestions([]);
    setShowSuggestions(false);
  };

  const handleImport = async () => {
    if (!importFile) { showToast('Select an xlsx file to import.', 'error'); return; }

    setStudentLoaded(false);
    setScrapedStudent(null);
    setDashboardData(null);
    setScraperApiStatus('idle');
    setSelectedPlannerIdx(0);
    setManualPlanner(null);
    setShowPlannerPicker(false);
    setShowImportPanel(false);
    setIsImported(false);
    setInternalLoading(true);

    try {
      const formData = new FormData();
      formData.append('file', importFile);
      const res = await fetch('/api/import', { method: 'POST', body: formData });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error ?? 'Failed to parse file.', 'error');
        return;
      }
      const { courseList } = await res.json();
      const student = buildStudentFromCourseList(withAddedUnits(courseList));

      setIsImported(true);
      setDataSource('import_xlsx');
      setScrapedStudent({ student, studentId: 'imported' });
      await fetchDashboardData('imported', student);
    } finally {
      setInternalLoading(false);
    }
  };

  const handleUnitInputChange = (value: string) => {
    setManualUnitForm((f) => ({ ...f, courseId: value.toUpperCase() }));
    if (unitSuggestionsTimerRef.current) clearTimeout(unitSuggestionsTimerRef.current);
    if (value.trim().length < 2) { setUnitSuggestions([]); setShowUnitSuggestions(false); return; }
    unitSuggestionsTimerRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/units?q=${encodeURIComponent(value)}`);
        if (!res.ok) return;
        const data = await res.json();
        setUnitSuggestions(data);
        setShowUnitSuggestions(data.length > 0);
      } catch {}
    }, 200);
  };

  const handleSelectUnitSuggestion = (unit: { unit_code: string; unit_name: string }) => {
    setShowUnitSuggestions(false);
    setUnitSuggestions([]);
    const code = unit.unit_code;
    if (manualUnits.some((u) => u.courseId === code)) { showToast('Unit code already added.', 'error'); return; }
    setManualUnits((prev) => [...prev, { courseId: code, courseTitle: unit.unit_name, level: '', credits: 3, creditsEarned: 3, status: 'Complete', grade: '', term: '' }]);
    setManualUnitForm((f) => ({ ...f, courseId: '' }));
  };

  const handleAddUnit = () => {
    const { courseId } = manualUnitForm;
    if (!courseId.trim()) { showToast('Unit code is required.', 'error'); return; }
    const code = courseId.trim().toUpperCase();
    if (manualUnits.some((u) => u.courseId === code)) { showToast('Unit code already added.', 'error'); return; }
    setManualUnits((prev) => [...prev, {
      courseId: code,
      courseTitle: '',
      level: '',
      credits: 3,
      creditsEarned: 3,
      status: 'Complete',
      grade: '',
      term: '',
    }]);
    setManualUnitForm({ courseId: '', courseTitle: '', credits: '', grade: '', term: '', status: 'Complete' });
  };

  const handleRemoveUnit = (index: number) => {
    setManualUnits((prev) => prev.filter((_, i) => i !== index));
  };

  // Term codes on the rows beat the fallback fields, because they state the intake outright: 2024_SEP_S1 is
  // Aug/Sept 2024. Read the same way as class estimation does. With no readable term, the fields are used.
  const intakeFor = (courseList: ScrapedCourseListItem[]): TermCodeIntake => {
    const codes = courseList.map((c) => c.term);
    const fromTerms = intakeFromTermCodes(codes);
    if (!fromTerms) return fallbackIntake;
    const first = earliestSemesterTerm(codes)!;
    setImportFirstTermYear(first.year);
    if (first.kind === 'semester') setImportFirstTerm(`${first.month >= 7 ? 'SEP' : 'FEB'}_${first.period}` as FirstTermCode);
    showToast(`Intake read from the earliest term: ${intakeLabel(fromTerms)}.`, 'info');
    return fromTerms;
  };

  // Units typed on Add Units are taken in the fallback first term. That is how a transcript missing its first
  // semester is completed: add those units here, then load the file, and the earliest term becomes the intake.
  const fallbackTermCode = `${importFirstTermYear}_${importFirstTerm}`;
  const firstTermLabel = `${FIRST_TERM_OPTIONS.find(([code]) => code === importFirstTerm)![1]} ${importFirstTermYear}`;
  const withAddedUnits = (fileRows: ScrapedCourseListItem[]): ScrapedCourseListItem[] => {
    const inFile = new Set(fileRows.map((row) => row.courseId.toUpperCase()));
    const added = manualUnits
      .filter((unit) => !inFile.has(unit.courseId.toUpperCase())) // the file row wins
      .map((unit) => ({ ...unit, term: unit.term || fallbackTermCode }));
    return [...added, ...fileRows];
  };

  // Upload Excel and Paste Table read the intake from the Term column, so the fields are only a fallback.
  const renderIntakeFields = () => (
    <div style={{ marginBottom: 12 }}>
      <ol style={{ fontSize: fs(11), color: 'var(--text-muted)', margin: '0 0 8px', paddingLeft: 18 }}>
        <li>Used only when the rows have no <strong>Term</strong> column. Otherwise the intake is read from the earliest term.</li>
        <li>If the file has no first semester: pick that term here, add its units on <strong>Add Units</strong>, then load the file.</li>
      </ol>
      <div style={{ display: 'flex', gap: 8 }}>
        <div>
          <div style={{ fontSize: fs(10), color: 'var(--text-muted)', textTransform: labelCase, letterSpacing: tracking('0.05em'), marginBottom: 4 }}>First Term Year</div>
          <input className={`${styles.formInput} ${styles.formInputMono}`} type="number" min={2000} max={2100} value={importFirstTermYear} onChange={(e) => setImportFirstTermYear(parseInt(e.target.value) || new Date().getFullYear())} />
        </div>
        <div>
          <div style={{ fontSize: fs(10), color: 'var(--text-muted)', textTransform: labelCase, letterSpacing: tracking('0.05em'), marginBottom: 4 }}>First Term</div>
          <select className={styles.enrollSelect} value={importFirstTerm} onChange={(e) => setImportFirstTerm(e.target.value as FirstTermCode)}>
            {FIRST_TERM_OPTIONS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
          </select>
        </div>
      </div>
      <div style={{ fontSize: fs(11), color: 'var(--text-muted)', marginTop: 6 }}>Intake: {intakeLabel(fallbackIntake)}</div>
    </div>
  );

  const buildStudentFromCourseList = (courseList: ScrapedCourseListItem[]): ScrapedStudent => {
    const creditsCompleted = courseList
      .filter((c) => c.status === 'Complete')
      .reduce((sum, c) => sum + (c.creditsEarned || 0), 0);
    const scheduledCredits = courseList
      .filter((c) => c.status === 'Current')
      .reduce((sum, c) => sum + (c.credits || 0), 0);
    const intake = intakeFor(courseList);
    const intakeMonth = intake.semester === 1 ? 2 : 8;
    const enrollmentDate = `01/${String(intakeMonth).padStart(2, '0')}/${intake.year}`;
    return { course: '', status: 'Active', cgpa: 0, creditsRequired: 0, creditsCompleted, gradeLevel: '', enrollmentDate, graduationDate: null, scheduledCredits, courseList };
  };

  const handleImportManual = async () => {
    if (manualUnits.length === 0) { showToast('Add at least one unit.', 'error'); return; }
    setStudentLoaded(false); setScrapedStudent(null); setDashboardData(null);
    setScraperApiStatus('idle'); setSelectedPlannerIdx(0); setManualPlanner(null);
    setShowPlannerPicker(false); setShowImportPanel(false); setIsImported(false);
    setInternalLoading(true);
    try {
      const student = buildStudentFromCourseList(withAddedUnits([]));
      setIsImported(true);
      setDataSource('import_manual');
      setScrapedStudent({ student, studentId: 'imported' });
      await fetchDashboardData('imported', student);
    } finally {
      setInternalLoading(false);
    }
  };

  const handleImportPaste = async () => {
    if (!pasteText.trim()) { showToast('Paste some data first.', 'error'); return; }
    const lines = pasteText.trim().split('\n').filter((l) => l.trim());
    const courseList: ScrapedCourseListItem[] = [];
    for (const line of lines) {
      const cells = line.split('\t').map((c) => c.trim());
      const code = cells[0];
      if (!code || /^(course|unit\s*code|code|courseid)/i.test(code)) continue;
      // Columns: Code(0) · Title(1) · Credits(2) · Earned(3) · Status(4) · Grade(5) · Term(6)
      const credits = parseFloat(cells[2] ?? '') || 0;
      const earned  = parseFloat(cells[3] ?? '') || 0;
      const status  = cells[4] || 'Complete';
      const grade   = cells[5] ?? '';
      const term    = cells[6] ?? '';
      courseList.push({ courseId: code.toUpperCase(), courseTitle: cells[1] ?? '', level: '', credits, creditsEarned: earned, status, grade, term });
    }
    if (courseList.length === 0) { showToast('No valid rows found. Check your paste format.', 'error'); return; }
    setStudentLoaded(false); setScrapedStudent(null); setDashboardData(null);
    setScraperApiStatus('idle'); setSelectedPlannerIdx(0); setManualPlanner(null);
    setShowPlannerPicker(false); setShowImportPanel(false); setIsImported(false);
    setInternalLoading(true);
    try {
      const student = buildStudentFromCourseList(withAddedUnits(courseList));
      setIsImported(true);
      setDataSource('import_paste');
      setScrapedStudent({ student, studentId: 'imported' });
      await fetchDashboardData('imported', student);
    } finally {
      setInternalLoading(false);
    }
  };

  const handleSearch = async () => {
    const id = studentIdInput.trim();
    if (!id) { showToast('Enter a Student ID.', 'error'); return; }
    setSuggestions([]);
    setShowSuggestions(false);
    setStudentLoaded(false);
    setScrapedStudent(null);
    setDashboardData(null);
    setScraperApiStatus('idle');
    setSelectedPlannerIdx(0);
    setManualPlanner(null);
    setShowPlannerPicker(false);
    setIsImported(false);
    setDataSource('scrape');
    setCustomPlan(null);
    setCustomPlanStart(null);
    setRetakeUnitCodes(new Set());
    setInjectedMinors(new Set());
    setPlanUnits([]);
    setPlanIntakeSemester(1);
    setPlanCompletedUnits([]);
    setPlanExtraUnits([]);
    setPlanElectiveCandidates([]);
    setPlanRequirements([]);
    setGeneratedSemesters([]);
    setIsPlanEdited(false);
    setRestoredSession(null);
    setScraperError(null);
    setInternalLoading(true);
    try {
      // Portal fetches need the CampusNexus database id, not just the student number.
      // A picked suggestion already has it; a typed id is resolved from the loaded list.
      let dbId = selectedStudentDbId;
      let studentName = selectedStudentName;
      if (!dbId) {
        const searchRes = await fetch(`/api/scraper/portal-students/search?q=${encodeURIComponent(id)}`).catch(() => null);
        if (!searchRes?.ok) {
          const errBody = await searchRes?.json().catch(() => null);
          const msg = errBody?.error ?? 'Could not look up that student. Log in on the Scraper page and wait for the student list to load.';
          showToast(msg, 'error');
          setScraperError(msg);
          return;
        }
        const searchData = await searchRes.json();
        const results: { student_id: string; name: string; db_id: number }[] = searchData.results ?? [];
        const match = results.find((r) => r.student_id === id) ?? (results.length === 1 ? results[0] : null);
        if (!match?.db_id) {
          const msg = 'Select a student from the suggestions.';
          showToast(msg, 'error');
          setScraperError(msg);
          return;
        }
        dbId = match.db_id;
        studentName = match.name ?? '';
        setSelectedStudentDbId(dbId);
        setSelectedStudentName(studentName);
      }

      // 1. Fetch enrollment list for this student
      const enrollRes = await fetch('/api/scraper/portal-enrollments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dbId }),
      }).catch(() => null);
      if (!enrollRes?.ok) {
        const errBody = await enrollRes?.json().catch(() => null);
        const msg = errBody?.error ?? 'Failed to fetch enrollments.';
        showToast(msg, 'error');
        setScraperError(msg);
        return;
      }
      const enrollData = await enrollRes.json();
      const enrollments: Enrollment[] = enrollData.enrollments ?? [];
      if (enrollments.length === 0) {
        const msg = enrollData.error ?? 'No enrollments found for this student.';
        showToast(msg, 'error');
        setScraperError(msg);
        return;
      }
      setEnrollmentsList(enrollments);

      // 2. Auto-select primary enrollment based on mode
      const selected = getPrimaryEnrollment(enrollments, enrollmentMode);
      if (!selected) {
        const msg = `No ${enrollmentMode} enrollment found.`;
        showToast(msg, 'error');
        setScraperError(msg);
        return;
      }

      // 3. Fetch degree audit for primary enrollment
      const student = await fetchViaPortal(dbId, id, selected.EnrollId);
      if (!student) return;

      // 4. For latest/earliest, also fetch and merge MPU courseList
      const mpuCourseList = enrollmentMode !== 'mpu'
        ? await fetchMpuCourseList(dbId, id, enrollments, selected.EnrollId)
        : [];

      const annotated = annotateScrapedStudent(student, enrollments, selected, studentName);
      setScrapedStudent({ student: annotated, studentId: id });
      await fetchDashboardData(id, annotated, mpuCourseList);
    } finally {
      setInternalLoading(false);
    }
  };

  const handleClear = () => {
    setJumpTo(null);
    setAutoSearch(false);
    setStudentLoaded(false);
    setStudentIdInput('');
    setSelectedStudentDbId(null);
    setSelectedStudentName('');
    setEnrollmentsList([]);
    setScrapedStudent(null);
    setDashboardData(null);
    setScraperApiStatus('idle');
    setManualPlanner(null);
    setShowPlannerPicker(false);
    setIsImported(false);
    setDataSource('scrape');
    setManualUnits([]);
    setPasteText('');
    setCustomPlan(null);
    setCustomPlanStart(null);
    setRetakeUnitCodes(new Set());
    setInjectedMinors(new Set());
    setPlanUnits([]);
    setPlanIntakeSemester(1);
    setPlanCompletedUnits([]);
    setPlanExtraUnits([]);
    setPlanElectiveCandidates([]);
    setPlanRequirements([]);
    setGeneratedSemesters([]);
    setIsPlanEdited(false);
    setRestoredSession(null);
    setScraperError(null);
    // REQ-SEC-101: no sessionStorage to remove, data was never persisted
    showToast('Student data cleared.', 'info');
  };

  // ── Opened from an AI Copilot button ───────────────────────────────────────
  // The loader (pages layout) has either filled the session with the student the
  // answer was about, or asks this page to search for them. Here the page fills
  // in its own search fields and, once the result is on screen, shows the part
  // the answer was about. Declared after the effect that resets the tab, so the
  // jump wins.
  const [jumpTo, setJumpTo] = useState<string | null>(null);
  const [autoSearch, setAutoSearch] = useState(false);
  // Held back until a search the link asked for has finished.
  const sectionAfterSearchRef = useRef<string | null>(null);

  useEffect(() => {
    if (!handoffArrival) return;
    setStudentIdInput(handoffArrival.studentId);
    setEnrollmentMode(handoffArrival.enrollMode);
    if (handoffArrival.load) {
      sectionAfterSearchRef.current = handoffArrival.section;
      setAutoSearch(true);
    } else {
      setSelectedStudentDbId(handoffArrival.dbId ?? null);
      setSelectedStudentName(handoffArrival.studentName ?? '');
      setEnrollmentsList(handoffArrival.enrollments ?? []);
      setJumpTo(handoffArrival.section);
    }
    setHandoffArrival(null);
  }, [handoffArrival, setHandoffArrival]);

  // No prepared data came with the link: search once the portal is ready.
  useEffect(() => {
    if (!autoSearch || !isLoggedIn || isLoadingStudentList || loading || !studentIdInput.trim()) return;
    setAutoSearch(false);
    const section = sectionAfterSearchRef.current;
    sectionAfterSearchRef.current = null;
    void handleSearch().then(() => {
      if (section) setJumpTo(section);
    });
  }, [autoSearch, isLoggedIn, isLoadingStudentList, loading, studentIdInput]);

  useEffect(() => {
    if (!jumpTo || !studentLoaded || !dashboardData || loading) return;
    const tabs = ['analytics', 'graduation', 'units', 'pathway'] as const;
    const tab = tabs.find((t) => t === jumpTo);
    if (tab) setResultTab(tab);
    setJumpTo(null);
    // Let the chosen tab render before scrolling to it.
    requestAnimationFrame(() => {
      document.getElementById(tab ? 'dash-result-tabs' : `dash-${jumpTo}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, [jumpTo, studentLoaded, dashboardData, loading]);

  return (
    <div className={styles.panel}>
      {isMeadow && (
        <PageHeader
          title="Major Detection"
          description={studentLoaded ? undefined : 'Find a student to see their best-fit major, how close they are to graduating and what is still left to take.'}
        />
      )}
      {/* Search bar */}
      <div className={styles.searchRow}>
        {isMeadow
          ? <Search className={styles.mSearchIcon} aria-hidden="true" />
          : <span style={{ fontSize: fs(13), color: 'var(--text-muted)' }}>🔍</span>}
        <div className={styles.suggestionsWrap}>
          <input
            className={`${styles.formInput} ${styles.formInputMono}`}
            value={studentIdInput}
            onChange={(e) => handleInputChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { setShowSuggestions(false); return; }
              if (e.key === 'Enter' && !isDisabled) handleSearch();
            }}
            onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
            onFocus={() => suggestions.length > 0 && setShowSuggestions(true)}
            placeholder={
              portalSessionStatus === 'idle'          ? 'Log in to portal' :
              portalSessionStatus === 'login-pending' ? 'Logging in to portal…' :
              portalSessionStatus === 'login-error'   ? 'Portal login failed. Please try again.' :
              isLoadingStudentList                    ? 'Loading student list…' :
              'Student ID or name'
            }
            disabled={isDisabled}
          />
          {selectedStudentName && (
            <div className={styles.selectedName}>{selectedStudentName}</div>
          )}
          {showSuggestions && suggestions.length > 0 && (
            <div className={styles.suggestionsList}>
              {suggestions.map((s, i) => (
                <div
                  key={i}
                  className={styles.suggestionItem}
                  onMouseDown={(e) => { e.preventDefault(); handleSelectSuggestion(s.id, s.name, s.db_id); }}
                >
                  <span className={styles.suggestionId}>{s.id}</span>
                  {s.name && <span className={styles.suggestionName}>{s.name}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
        {isLoadingStudentList && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: fs(12), color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
            <div className={styles.spinner} style={{ width: 14, height: 14, borderWidth: 2 }} />
            Loading student list…
          </div>
        )}
        <select
          className={styles.enrollSelect}
          value={enrollmentMode}
          onChange={(e) => setEnrollmentMode(e.target.value as 'latest' | 'earliest' | 'mpu')}
          disabled={isDisabled}
        >
          <option value="latest">Latest</option>
          <option value="earliest">Earliest</option>
          <option value="mpu">MPU</option>
        </select>
        <button className={styles.btnPrimary} onClick={handleSearch} disabled={isDisabled}>
          Search
        </button>
        <button
          className={styles.btnSecondary}
          onClick={() => setShowImportPanel((v) => !v)}
          disabled={loading}
        >
          Import
        </button>
      </div>

      {/* Import Panel */}
      {showImportPanel && (
        <div className={styles.importPanel}>
          {/* Tab bar */}
          <div style={{ display: 'flex', gap: 4, marginBottom: 12 }}>
            {(['xlsx', 'intake', 'manual', 'paste'] as const).map((mode) => (
              <button key={mode} onClick={() => setImportMode(mode)} style={{ fontSize: fs(11), padding: '3px 10px', borderRadius: radius(3), border: '1px solid var(--panel-border)', background: importMode === mode ? 'var(--interactive, var(--accent-blue, #2563eb))' : 'transparent', color: importMode === mode ? '#fff' : 'var(--text-muted)', cursor: 'pointer', fontWeight: importMode === mode ? 600 : 400 }}>
                {mode === 'xlsx' ? 'Upload Excel' : mode === 'intake' ? 'Intake (fallback)' : mode === 'manual' ? 'Add Units' : 'Paste Table'}
              </button>
            ))}
          </div>

          {/* Tab: Intake (fallback). Used for rows with no Term column, and always for Add Units */}
          {importMode === 'intake' && (
            <>
              {renderIntakeFields()}
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button className={styles.btnSecondary} onClick={() => setShowImportPanel(false)}>Cancel</button>
              </div>
            </>
          )}

          {/* Add Units has no terms, so it always uses the fallback intake: say which one */}
          {importMode === 'manual' && (
            <div style={{ fontSize: fs(11), color: 'var(--text-muted)', marginBottom: 12 }}>
              <div style={{ marginBottom: 4 }}>
                Units added here are taken in{' '}
                <strong style={{ color: 'var(--text-primary)', background: 'var(--card-bg)', border: '1px solid var(--panel-border)', borderRadius: radius(3), padding: '1px 6px' }}>{firstTermLabel}</strong>
                {' '}· intake {intakeLabel(fallbackIntake)}
              </div>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                <li>To change the term, use the <strong>Intake (fallback)</strong> tab.</li>
                <li>Load them here on their own, or with a file on <strong>Upload Excel</strong> or <strong>Paste Table</strong>.</li>
              </ul>
            </div>
          )}

          {/* Tab: Upload Excel */}
          {importMode === 'xlsx' && (
            <>
              <div style={{ marginBottom: 10 }}>
                <div style={{ fontSize: fs(10), color: 'var(--text-muted)', textTransform: labelCase, letterSpacing: tracking('0.05em'), marginBottom: 4 }}>Results File (.xlsx) <span style={{ color: 'var(--accent-red)' }}>*</span></div>
                <input type="file" accept=".xlsx" style={{ fontSize: fs(12), color: 'var(--text-primary)' }} onChange={(e) => setImportFile(e.target.files?.[0] ?? null)} />
                {importFile && <div style={{ fontSize: fs(11), color: 'var(--text-muted)', marginTop: 4 }}>{importFile.name}</div>}
                <div style={{ fontSize: fs(11), color: 'var(--text-muted)', marginTop: 6 }}>
                  The first sheet needs a header row with the columns <strong>Course</strong>, <strong>Credits</strong>, <strong>Earned</strong> and <strong>Status</strong>
                  {' '}(and optionally <strong>Course Title</strong>, <strong>Grade</strong> and <strong>Term</strong>). Column order does not matter.
                </div>
              </div>
              {manualUnits.length === 0 && (
                <div style={{ fontSize: fs(11), color: 'var(--text-muted)', marginBottom: 10 }}>
                  <Info size={13} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 4, color: 'var(--interactive, var(--accent-blue, #2563eb))' }} />
                  File has no first semester?{' '}
                  <button type="button" onClick={() => setImportMode('intake')} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--interactive, var(--accent-blue, #2563eb))', textDecoration: 'underline', cursor: 'pointer', fontSize: 'inherit' }}>
                    Go to Intake (fallback)
                  </button>
                  {' '}to pick it, then add its units on Add Units.
                </div>
              )}
              {manualUnits.length > 0 && (
                <div style={{ fontSize: fs(11), color: 'var(--text-muted)', marginBottom: 10 }}>
                  Also loads {manualUnits.length} unit{manualUnits.length !== 1 ? 's' : ''} from Add Units, taken in {firstTermLabel}.
                </div>
              )}
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button className={styles.btnSecondary} onClick={() => setShowImportPanel(false)}>Cancel</button>
                <button className={styles.btnPrimary} onClick={handleImport} disabled={!importFile}>Load</button>
              </div>
            </>
          )}

          {/* Tab: Add Units (individual entry) */}
          {importMode === 'manual' && (
            <>
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', marginBottom: 8 }}>
                <div style={{ flex: 1, position: 'relative' }}>
                  <div style={{ fontSize: fs(10), color: 'var(--text-muted)', textTransform: labelCase, letterSpacing: tracking('0.05em'), marginBottom: 4 }}>Unit Code or Name</div>
                  <input
                    className={`${styles.formInput} ${styles.formInputMono}`}
                    style={{ width: '100%' }}
                    placeholder="e.g. BACS2003 or Data Structures"
                    value={manualUnitForm.courseId}
                    onChange={(e) => handleUnitInputChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') { setShowUnitSuggestions(false); handleAddUnit(); }
                      if (e.key === 'Escape') setShowUnitSuggestions(false);
                    }}
                    onBlur={() => setTimeout(() => setShowUnitSuggestions(false), 150)}
                    onFocus={() => unitSuggestions.length > 0 && setShowUnitSuggestions(true)}
                    autoComplete="off"
                  />
                  {showUnitSuggestions && unitSuggestions.length > 0 && (
                    <div className={styles.suggestionsList} style={{ top: '100%', zIndex: 20 }}>
                      {unitSuggestions.map((u) => (
                        <div
                          key={u.unit_code}
                          className={styles.suggestionItem}
                          onMouseDown={(e) => { e.preventDefault(); handleSelectUnitSuggestion(u); }}
                        >
                          <span className={styles.suggestionId}>{u.unit_code}</span>
                          {u.unit_name && <span className={styles.suggestionName}>{u.unit_name}</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <button className={styles.btnPrimary} onClick={() => { setShowUnitSuggestions(false); handleAddUnit(); }}>+ Add</button>
              </div>
              {manualUnits.length > 0 && (
                <div style={{ border: '1px solid var(--panel-border)', borderRadius: radius(3), marginBottom: 8, maxHeight: 180, overflowY: 'auto', display: 'flex', flexWrap: 'wrap', gap: 6, padding: '8px 10px' }}>
                  {manualUnits.map((u, i) => (
                    <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'var(--card-bg)', border: '1px solid var(--panel-border)', borderRadius: radius(3), padding: '2px 8px', fontFamily: 'monospace', fontSize: fs(11) }}>
                      {u.courseId}
                      <button onClick={() => handleRemoveUnit(i)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--accent-red)', fontSize: fs(11), padding: 0, lineHeight: 1 }}>✕</button>
                    </span>
                  ))}
                </div>
              )}
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', alignItems: 'center' }}>
                {manualUnits.length > 0 && <span style={{ fontSize: fs(11), color: 'var(--text-muted)' }}>{manualUnits.length} unit{manualUnits.length !== 1 ? 's' : ''}</span>}
                <button className={styles.btnSecondary} onClick={() => setShowImportPanel(false)}>Cancel</button>
                <button className={styles.btnPrimary} onClick={handleImportManual} disabled={manualUnits.length === 0}>Load</button>
              </div>
            </>
          )}

          {/* Tab: Paste Table */}
          {importMode === 'paste' && (
            <>
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: fs(10), color: 'var(--text-muted)', textTransform: labelCase, letterSpacing: tracking('0.05em'), marginBottom: 6 }}>Paste from Excel or student portal</div>
                {/* Column reference header */}
                <div style={{ display: 'grid', gridTemplateColumns: '90px 1fr 60px 60px 80px 55px 110px', gap: 0, marginBottom: 2, border: '1px solid var(--panel-border)', borderRadius: '3px 3px 0 0', overflow: 'hidden' }}>
                  {[['#1', 'Course'], ['#2', 'Course Title'], ['#3', 'Credits'], ['#4', 'Earned'], ['#5', 'Status'], ['#6', 'Grade'], ['#7', 'Term']].map(([num, label]) => (
                    <div key={num} style={{ padding: '3px 6px', background: 'var(--card-bg)', borderRight: '1px solid var(--panel-border)' }}>
                      <div style={{ fontSize: fs(9), color: 'var(--text-muted)', lineHeight: 1.2 }}>{num}</div>
                      <div style={{ fontSize: fs(10), fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</div>
                    </div>
                  ))}
                </div>
                <textarea
                  className={styles.formInput}
                  style={{ width: '100%', minHeight: 140, fontFamily: 'monospace', fontSize: fs(11), resize: 'vertical', boxSizing: 'border-box', borderRadius: '0 0 3px 3px', borderTop: 'none' }}
                  placeholder={'COS10003\tComputer and Logic Essentials\t12.5\t12.5\tComplete\tHD\t2024_FEB_S1\nCOS30015\tIT Security\t12.5\t0\tCurrent\t\t2026_MAR_S1\nCOS10022\tData Science Principles\t12.5\t0\tFuture\t\t'}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                />
                <div style={{ fontSize: fs(10), color: 'var(--text-muted)', marginTop: 4 }}>Header row is auto-skipped. Empty Grade and Term cells are allowed.</div>
              </div>
              {manualUnits.length > 0 && (
                <div style={{ fontSize: fs(11), color: 'var(--text-muted)', marginBottom: 10 }}>
                  Also loads {manualUnits.length} unit{manualUnits.length !== 1 ? 's' : ''} from Add Units, taken in {firstTermLabel}.
                </div>
              )}
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button className={styles.btnSecondary} onClick={() => setShowImportPanel(false)}>Cancel</button>
                <button className={styles.btnPrimary} onClick={handleImportPaste} disabled={!pasteText.trim()}>Load</button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Import action bar, shown instead of identity card for imports */}
      {isImported && studentLoaded && dashboardData && (isMeadow ? (() => {
        const s = scrapedStudent?.student;
        const units = s?.courseList ?? [];
        const source = dataSource === 'import_paste' ? 'pasted table' : dataSource === 'import_manual' ? 'units entered by hand' : 'Excel file';
        return (
          <section className={styles.mStudentCard}>
            <div className={styles.mStudentTop}>
              <span className={styles.mAvatar} aria-hidden="true"><GraduationCap /></span>
              <div className={styles.mStudentWho}>
                <h2 className={styles.mStudentName}>Imported transcript</h2>
                <span className={styles.mStudentMeta}>{units.length} units from a {source}</span>
              </div>
              <div className={styles.mStudentActions}>
                <button className={styles.btnSecondary} onClick={() => setShowExportModal(true)}><Download aria-hidden="true" />Export</button>
                <button className={styles.btnDanger} onClick={handleClear}><X aria-hidden="true" />Clear</button>
              </div>
            </div>
            <div className={styles.mStatGrid}>
              <div className={styles.mStat}><span className={styles.mStatLabel}>Credits completed</span><span className={styles.mStatValue}>{s?.creditsCompleted ?? 0}</span></div>
              <div className={styles.mStat}><span className={styles.mStatLabel}>Credits this term</span><span className={styles.mStatValue}>{s?.scheduledCredits ?? 0}</span></div>
              <div className={styles.mStat}><span className={styles.mStatLabel}>Units on record</span><span className={styles.mStatValue}>{units.length}</span></div>
            </div>
          </section>
        );
      })() : (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, marginBottom: 14 }}>
          <button className={styles.btnSecondary} onClick={() => setShowExportModal(true)}>Export</button>
          <button className={styles.btnDanger} onClick={handleClear}>✕ Clear</button>
        </div>
      ))}

      {/* Loading states */}
      {!isLoggedIn && portalSessionStatus !== 'login-pending' && !studentLoaded && isMeadow && (
        <StateCard icon={<Lock />} title="Log in to the student portal">
          Use Log in to Portal in the sidebar to search for students, or bring in results with Import.
        </StateCard>
      )}
      {!isLoggedIn && portalSessionStatus !== 'login-pending' && !studentLoaded && !isMeadow && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '60px 20px', textAlign: 'center' }}>
          <div style={{ fontSize: 48, opacity: 0.25 }}>🔒</div>
          <div style={{ fontSize: fs(14), fontWeight: 600, marginTop: 12 }}>Log in to proceed</div>
          <div style={{ fontSize: fs(12), color: 'var(--text-muted)', marginTop: 4 }}>Log in to the student portal via the Scraper page to search for students.</div>
        </div>
      )}

      {portalSessionStatus === 'login-pending' && isMeadow && (
        <StateCard busy title="Logging in to portal…" />
      )}
      {portalSessionStatus === 'login-pending' && !isMeadow && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '60px 20px', textAlign: 'center' }}>
          <div className={styles.spinner} />
          <div style={{ fontSize: fs(14), fontWeight: 600, marginTop: 12 }}>Logging in to portal...</div>
        </div>
      )}

      {loading && !scrapedStudent && isMeadow && (
        <StateCard busy title="Retrieving data…" />
      )}
      {loading && !scrapedStudent && !isMeadow && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '60px 20px', textAlign: 'center' }}>
          <div className={styles.spinner} />
          <div style={{ fontSize: fs(13), color: 'var(--text-muted)', marginTop: 12 }}>Retrieving data...</div>
        </div>
      )}

      {/* Scrape error / retry panel (REQ-FUN-105) */}
      {isLoggedIn && !loading && !studentLoaded && scraperError && isMeadow && (
        <StateCard tone="error" icon={<TriangleAlert />} title="Could not load this student">
          <span>{scraperError}</span>
          <span className={styles.mStateActions}>
            <button className={styles.btnPrimary} onClick={handleSearch} disabled={!studentIdInput.trim()}>Retry</button>
            <button className={styles.btnSecondary} onClick={() => { setScraperError(null); setShowImportPanel(true); }}>Enter Data Manually</button>
          </span>
        </StateCard>
      )}
      {isLoggedIn && !loading && !studentLoaded && scraperError && !isMeadow && (
        <div style={{ border: '1px solid rgba(var(--tint-red, 244,135,113),0.5)', borderRadius: radius(4), padding: '16px 18px', marginBottom: 14, background: 'rgba(var(--tint-red, 244,135,113),0.07)' }}>
          <div style={{ fontSize: fs(13), fontWeight: 600, color: 'var(--accent-red)', marginBottom: 6 }}>Scrape Failed</div>
          <div style={{ fontSize: fs(12), color: 'var(--text-muted)', marginBottom: 12 }}>{scraperError}</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className={styles.btnPrimary}
              onClick={handleSearch}
              disabled={!studentIdInput.trim()}
            >
              Retry
            </button>
            <button
              className={styles.btnSecondary}
              onClick={() => { setScraperError(null); setShowImportPanel(true); }}
            >
              Enter Data Manually
            </button>
          </div>
        </div>
      )}

      {/* Empty state */}
      {isLoggedIn && !loading && !studentLoaded && !scraperError && isMeadow && (
        <StateCard icon={<GraduationCap />} title="Search for a student to begin">
          Type a student ID or name above, choose which enrolment to check, then press Search.
        </StateCard>
      )}
      {isLoggedIn && !loading && !studentLoaded && !scraperError && !isMeadow && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '60px 20px', textAlign: 'center' }}>
          <div style={{ fontSize: 48, opacity: 0.25 }}>🎓</div>
          <div style={{ fontSize: fs(14), fontWeight: 600 }}>Enter a Student ID to begin</div>
        </div>
      )}

      {/* Identity Card, shown only for scraped (not imported) results */}
      {scrapedStudent && !isImported && (() => {
        const s = scrapedStudent.student;
        const fields: [string, string][] = [
          ['Student ID',        scrapedStudent.studentId ?? '—'],
          ['GPA',               s?.cgpa != null ? String(s.cgpa) : '—'],
          ['Grade Level',       s?.gradeLevel || '—'],
          ['Enroll Date',       s?.enrollmentDate || '—'],
          ['Exp. Grad Date',    s?.graduationDate || '—'],
          ['Credits Required',  s?.creditsRequired != null ? String(s.creditsRequired) : '—'],
          ['Credits Completed', s?.creditsCompleted != null ? String(s.creditsCompleted) : '—'],
        ];
        const enrolmentOptions = scrapedStudent?.student?.enrollmentOptions ?? [];
        const currentEnrolment = scrapedStudent?.student?.selectedEnrollment;
        if (isMeadow) {
          const name = s?.studentName || scrapedStudent.studentId || '—';
          const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w: string) => w[0]).join('').toUpperCase();
          const completed = s?.creditsCompleted ?? null;
          const required = s?.creditsRequired ?? null;
          const creditPct = completed != null && required ? Math.min((completed / required) * 100, 100) : 0;
          const meta = [scrapedStudent.studentId, s?.gradeLevel, s?.enrollmentDate ? `Enrolled ${s.enrollmentDate}` : null].filter(Boolean).join(' · ');
          return (
            <section className={styles.mStudentCard}>
              <div className={styles.mStudentTop}>
                <span className={styles.mAvatar} aria-hidden="true">{initials || <GraduationCap />}</span>
                <div className={styles.mStudentWho}>
                  <h2 className={styles.mStudentName}>{name}</h2>
                  {meta && <span className={styles.mStudentMeta}>{meta}</span>}
                </div>
                <div className={styles.mStudentActions}>
                  {dashboardData && (
                    <button className={styles.btnSecondary} onClick={() => setShowExportModal(true)}><Download aria-hidden="true" />Export</button>
                  )}
                  <button className={styles.btnDanger} onClick={handleClear}><X aria-hidden="true" />Clear</button>
                </div>
              </div>
              <div className={styles.mStatGrid}>
                <div className={`${styles.mStat} ${styles.mStatWide}`}>
                  <span className={styles.mStatLabel}>Credits completed</span>
                  <span className={styles.mStatValue}>
                    {completed ?? '—'}{required != null && <span className={styles.mStatOf}> / {required}</span>}
                  </span>
                  {required ? <ProgressBar pct={creditPct} color="var(--accent-green)" /> : null}
                </div>
                <div className={styles.mStat}><span className={styles.mStatLabel}>GPA</span><span className={styles.mStatValue}>{s?.cgpa != null ? String(s.cgpa) : '—'}</span></div>
                <div className={styles.mStat}><span className={styles.mStatLabel}>Expected graduation</span><span className={styles.mStatValue}>{s?.graduationDate || '—'}</span></div>
              </div>
              {enrolmentOptions.length > 0 && (
                <div className={styles.mEnrolRow}>
                  <span className={styles.mEnrolLabel}>Enrolment</span>
                  {enrolmentOptions.map((opt) => {
                    const active = opt.text === currentEnrolment;
                    return (
                      <button
                        key={opt.text}
                        className={`${styles.mEnrolChip} ${active ? styles.mEnrolChipActive : ''}`}
                        onClick={() => !active && handleSwitchEnrollment(opt.text)}
                        disabled={loading}
                        aria-pressed={active}
                      >{opt.text}</button>
                    );
                  })}
                </div>
              )}
            </section>
          );
        }
        return (
          <div style={{ background: 'var(--card-bg)', border: '1px solid var(--panel-border)', borderRadius: radius(4), padding: '12px 14px', marginBottom: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: fs(14), fontWeight: 600 }}>{s?.studentName || scrapedStudent.studentId || '—'}</div>
              </div>
              {dashboardData && (
                <button className={styles.btnSecondary} onClick={() => setShowExportModal(true)}>Export</button>
              )}
              <button className={styles.btnDanger} onClick={handleClear}>✕ Clear</button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: '6px 16px' }}>
              {fields.map(([label, value]) => (
                <div key={label}>
                  <div style={{ fontSize: fs(10), color: 'var(--text-muted)', textTransform: labelCase, letterSpacing: tracking('0.05em') }}>{label}</div>
                  <div style={{ fontSize: fs(12), fontWeight: 500 }}>{value}</div>
                </div>
              ))}
            </div>
            {(() => {
              const options = scrapedStudent?.student?.enrollmentOptions;
              if (!options || options.length === 0) return null;
              const current = scrapedStudent?.student?.selectedEnrollment;
              return (
                <div id="dash-enrollment" style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--panel-border)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: fs(10), color: 'var(--text-muted)', textTransform: labelCase, letterSpacing: tracking('0.05em'), whiteSpace: 'nowrap' }}>Enrolment</span>
                  {options.map((opt) => {
                    const active = opt.text === current;
                    return (
                      <button
                        key={opt.text}
                        onClick={() => !active && handleSwitchEnrollment(opt.text)}
                        disabled={loading}
                        style={{
                          fontSize: fs(11), padding: '2px 10px', borderRadius: 12, cursor: active ? 'default' : 'pointer',
                          border: active ? '1px solid var(--accent-blue)' : '1px solid var(--panel-border)',
                          background: active ? 'var(--active-bg, rgba(111,163,200,0.15))' : 'transparent',
                          color: active ? 'var(--accent-blue)' : 'var(--text-muted)',
                          fontWeight: active ? 600 : 400,
                        }}
                      >{opt.text}</button>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        );
      })()}

      {/* Matching spinner, shown after scrape, before match result */}
      {scrapedStudent && !dashboardData && loading && isMeadow && (
        <StateCard busy title="Matching student to planners…" />
      )}
      {scrapedStudent && !dashboardData && loading && !isMeadow && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '40px 20px', textAlign: 'center' }}>
          <div className={styles.spinner} />
          <div style={{ fontSize: fs(13), color: 'var(--text-muted)', marginTop: 12 }}>Matching student to planner...</div>
        </div>
      )}

      {/* Dashboard Content */}
      {!loading && studentLoaded && dashboardData && (() => {
        const isMpu = (scrapedStudent?.student?.selectedEnrollment ?? '').includes('Mata Pelajaran Umum');

        if (isMpu) {
          const courseList: any[] = scrapedStudent?.student?.courseList ?? [];
          return (
            <div>
              <div className={styles.sectionTitle}>Course List</div>
              <div style={{ overflowX: 'auto', border: '1px solid var(--panel-border)', borderRadius: radius(4) }}>
                <table className={styles.table} style={{ tableLayout: 'fixed', width: '100%' }}>
                  <colgroup>
                    <col style={{ width: colWidth(110) }} />
                    <col style={{ width: 'auto' }} />
                    <col style={{ width: colWidth(60) }} />
                    <col style={{ width: colWidth(70) }} />
                    <col style={{ width: colWidth(70) }} />
                    <col style={{ width: colWidth(110) }} />
                    <col style={{ width: colWidth(70) }} />
                    <col style={{ width: colWidth(110) }} />
                  </colgroup>
                  <thead>
                    <tr><th>Course ID</th><th>Course Title</th><th>Level</th><th>Credits</th><th>Earned</th><th>Status</th><th>Grade</th><th>Term</th></tr>
                  </thead>
                  <tbody>
                    {courseList.map((c: any, i: number) => (
                      <tr key={c.courseId ?? i}>
                        <td><UnitLink code={c.courseId}><InlineCode>{c.courseId}</InlineCode></UnitLink></td>
                        <td>{c.courseTitle}</td>
                        <td>{c.level ?? '—'}</td>
                        <td>{c.credits}</td>
                        <td>{c.creditsEarned}</td>
                        <td>{c.status}</td>
                        <td>{c.grade}</td>
                        <td>{c.term}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        }
         
        {/* Graduation check */}
        const matchPayload = dashboardData.match;
        const totalCredits = matchPayload.totalCredits || 0;
        const missingCoreCount = matchPayload.unmatchedCore?.length || 0;
        const isGraduationReady = missingCoreCount === 0 && totalCredits >= 300;

        return (
          <div className={`${styles.resultsLayout} ${resultTab === 'units' ? styles.resultsWide : ''}`}>

          {/* REQ-FUN-611: No Major Detected panel */}
          <div className={styles.resultsNotice}>
          {dashboardData.match.status === 'noMajorDetected' && (() => {
            const closest = (dashboardData.match.rankedPlanners ?? []).slice(0, 3);
            return (
              <div style={{ border: '1px solid rgba(var(--tint-red, 244,135,113),0.5)', borderRadius: radius(4), padding: '14px 16px', marginBottom: 14, background: 'rgba(var(--tint-red, 244,135,113),0.07)' }}>
                <div style={{ fontSize: fs(13), fontWeight: 700, color: 'var(--accent-red)', marginBottom: 4 }}>
                  No Major Detected
                </div>
                <div style={{ fontSize: fs(12), color: 'var(--text-muted)', marginBottom: closest.length > 0 ? 10 : 0 }}>
                  No single planner stands out for this student yet: either none reached the detection threshold, or everything they have taken is shared by more than one major.
                  {closest.length > 0 ? ' Closest matches and their completion gaps:' : ' No planners are stored yet — upload a study planner PDF to begin.'}
                </div>
                {closest.map((r: any) => (
                  <div key={r.plannerID} style={{ background: 'var(--card-bg)', border: '1px solid var(--panel-border)', borderRadius: radius(3), padding: '10px 12px', marginBottom: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 6 }}>
                      <span style={{ fontSize: fs(12), fontWeight: 600, flex: 1 }}>{r.majorName || '—'}</span>
                      <span style={{ fontSize: fs(11), fontFamily: 'var(--font-mono)', color: 'var(--accent-orange)' }}>{r.matchPct}% match</span>
                    </div>
                    {r.missingCore?.length > 0 && (
                      <div style={{ fontSize: fs(11), marginBottom: 3 }}>
                        <span style={{ color: 'var(--text-muted)' }}>Missing core: </span>
                        {r.missingCore.map((c: string) => (
                          <code key={c} style={{ color: 'var(--accent-red)', fontFamily: 'var(--font-mono)', marginRight: 4, fontSize: fs(10) }}>{c}</code>
                        ))}
                      </div>
                    )}
                    {r.missingMajorCore?.length > 0 && (
                      <div style={{ fontSize: fs(11) }}>
                        <span style={{ color: 'var(--text-muted)' }}>Missing major core: </span>
                        {r.missingMajorCore.map((c: string) => (
                          <code key={c} style={{ color: 'var(--accent-orange)', fontFamily: 'var(--font-mono)', marginRight: 4, fontSize: fs(10) }}>{c}</code>
                        ))}
                      </div>
                    )}
                    {(!r.missingCore?.length && !r.missingMajorCore?.length) && (
                      <div style={{ fontSize: fs(11), color: 'var(--text-muted)' }}>No gap data available.</div>
                    )}
                  </div>
                ))}
              </div>
            );
          })()}

          </div>

          <div className={styles.plannerRail}>
          {/* Ranked Planners as tabs */}
          <div id="dash-ranked-planners" className={styles.sectionTitle}>Ranked Planners</div>
          <div className={styles.plannerTabBar} role="tablist" aria-label="Ranked majors">
            {dashboardData.match.rankedPlanners.slice(0, 3).map((ranked: any, idx: number) => {
              const planner = dashboardData.planners[idx];
              const isSelected = selectedPlannerIdx === idx;
              const rankColor = idx === 0 ? 'var(--accent-blue)' : idx === 1 ? 'var(--accent-yellow)' : 'var(--accent-orange)';
              const meta = [
                planner?.course?.name,
                planner?.intake_year,
                planner?.intake_month != null
                  ? new Date(2000, planner.intake_month - 1).toLocaleString('default', { month: 'long' })
                  : null,
              ].filter(Boolean).join(' · ');
              return (
                <button
                  key={ranked.plannerID}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`${styles.plannerTab} ${isSelected ? styles.plannerTabActive : ''}`}
                  onClick={() => setSelectedPlannerIdx(idx)}
                >
                  <div className={styles.plannerTabTop}>
                    <span className={styles.plannerTabRank} style={{ color: rankColor }}>#{idx + 1}</span>
                    <span className={styles.plannerTabPct} style={{ color: rankColor }}>{ranked.matchPct}%</span>
                  </div>
                  <div className={styles.plannerTabName}>{ranked.majorName || '—'}</div>
                  {meta && <div className={styles.plannerTabMeta}>{meta}</div>}
                  <ProgressBar pct={ranked.matchPct} color={rankColor} />
                </button>
              );
            })}

            {manualPlanner && (() => {
              const isSelected = selectedPlannerIdx === -1;
              const meta = [
                manualPlanner.course?.name,
                manualPlanner.intake_year,
                manualPlanner.intake_month != null
                  ? new Date(2000, manualPlanner.intake_month - 1).toLocaleString('default', { month: 'long' })
                  : null,
              ].filter(Boolean).join(' · ');
              return (
                <button
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`${styles.plannerTab} ${isSelected ? styles.plannerTabActive : ''}`}
                  onClick={() => setSelectedPlannerIdx(-1)}
                >
                  <div className={styles.plannerTabTop}>
                    <span className={styles.plannerTabRank} style={{ color: 'var(--accent-purple)' }}>M</span>
                    <span
                      className={styles.btnDanger}
                      style={{ fontSize: fs(11), padding: '2px 8px' }}
                      onClick={(e) => { e.stopPropagation(); setManualPlanner(null); if (selectedPlannerIdx === -1) setSelectedPlannerIdx(0); }}
                    >✕</span>
                  </div>
                  <div className={styles.plannerTabName}>{manualPlanner.major?.name ?? manualPlanner.course?.name ?? '—'}</div>
                  {meta && <div className={styles.plannerTabMeta}>{meta}</div>}
                </button>
              );
            })()}
          </div>

          {/* Planner picker */}
          <div style={{ marginBottom: 12 }}>
            <button
              className={styles.btnSecondary}
              style={{ fontSize: fs(11), width: '100%' }}
              onClick={openPlannerPicker}
            >
              {showPlannerPicker ? '▲ Close planner search' : '▼ Match against a different planner'}
            </button>
            {showPlannerPicker && (
              <div style={{ marginTop: 6, border: '1px solid var(--panel-border)', borderRadius: radius(4), overflow: 'hidden' }}>
                <div style={{ padding: '6px 8px', background: 'var(--surface-bg)', borderBottom: '1px solid var(--panel-border)' }}>
                  <input
                    autoFocus
                    className={styles.formInput}
                    style={{ width: '100%', fontSize: fs(12) }}
                    placeholder="Search by course, major, or year..."
                    value={plannerPickerSearch}
                    onChange={(e) => setPlannerPickerSearch(e.target.value)}
                  />
                </div>
                <div style={{ maxHeight: 220, overflowY: 'auto' }}>
                  {allPlanners === null ? (
                    <div style={{ padding: '12px 14px', fontSize: fs(12), color: 'var(--text-muted)' }}>Loading...</div>
                  ) : (() => {
                    const q = plannerPickerSearch.toLowerCase();
                    const filtered = allPlanners.filter((p) =>
                      !q ||
                      p.course?.name?.toLowerCase().includes(q) ||
                      p.major?.name?.toLowerCase().includes(q) ||
                      String(p.intake_year).includes(q)
                    );
                    if (filtered.length === 0) return (
                      <div style={{ padding: '12px 14px', fontSize: fs(12), color: 'var(--text-muted)' }}>No planners found.</div>
                    );
                    return filtered.map((p: any) => (
                      <div
                        key={p.id}
                        onClick={() => selectManualPlanner(p.id)}
                        style={{
                          padding: '8px 12px', fontSize: fs(12), cursor: 'pointer',
                          borderBottom: '1px solid var(--panel-border)',
                          background: manualPlanner?.id === p.id ? 'var(--active-bg)' : undefined,
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--card-hover)')}
                        onMouseLeave={(e) => (e.currentTarget.style.background = manualPlanner?.id === p.id ? 'var(--active-bg)' : '')}
                      >
                        <div style={{ fontWeight: 600 }}>{p.major?.name ?? p.course?.name ?? '—'}</div>
                        <div style={{ color: 'var(--text-muted)', fontSize: fs(11) }}>
                          {[p.course?.name, p.intake_year,
                            p.intake_month != null
                              ? new Date(2000, p.intake_month - 1).toLocaleString('default', { month: 'long' })
                              : null,
                            p._count?.units != null ? `${p._count.units} units` : null,
                          ].filter(Boolean).join(' · ')}
                        </div>
                      </div>
                    ));
                  })()}
                </div>
              </div>
            )}
          </div>

          </div>

          <div className={styles.resultsMain}>
          <MpuToggle hiddenNote="MPU units are hidden. The match and the graduation result do not change." />
          <div id="dash-result-tabs" className={styles.resultTabBar} role="tablist" aria-label="Match result views">
            <button
              type="button"
              role="tab"
              aria-selected={resultTab === 'analytics'}
              className={`${styles.resultTab} ${resultTab === 'analytics' ? styles.resultTabActive : ''}`}
              onClick={() => setResultTab('analytics')}
            >
              Analytics
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={resultTab === 'graduation'}
              className={`${styles.resultTab} ${resultTab === 'graduation' ? styles.resultTabActive : ''}`}
              onClick={() => setResultTab('graduation')}
            >
              Graduation
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={resultTab === 'units'}
              className={`${styles.resultTab} ${resultTab === 'units' ? styles.resultTabActive : ''}`}
              onClick={() => setResultTab('units')}
            >
              Unit Plan
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={resultTab === 'pathway'}
              className={`${styles.resultTab} ${resultTab === 'pathway' ? styles.resultTabActive : ''}`}
              onClick={() => setResultTab('pathway')}
            >
              Student Pathway
            </button>
          </div>

          {resultTab === 'analytics' && (
          <div className={styles.resultTabPanel}>
          <div className={styles.sectionTitle}>Analytics</div>
          <div className={styles.analyticsGrid}>

            {/* Not Yet Taken */}
            {(() => {
            const activePlanner = selectedPlannerIdx === -1 ? manualPlanner : dashboardData?.planners?.[selectedPlannerIdx];
            
            const allStudentUnits = [
              ...(scrapedStudent?.student?.courseList ?? []),
              ...(dashboardData?.mpuCourseList ?? [])
            ];
            
            // Keyed on normalised (uppercase) unit codes, so normalise the lookup side too.
            const studentUnitStates = resolveUnitStates(allStudentUnits);
            const doneCodes = new Set(
              [...studentUnitStates].filter(([, state]) => state === 'passed').map(([code]) => code)
            );
            const doingCodes = new Set(
              [...studentUnitStates].filter(([, state]) => state === 'in_progress').map(([code]) => code)
            );

            const notTaken = (activePlanner?.units ?? [])
              .filter((u: any) =>
                u.unit !== null &&
                (showMpu || !isMpuUnit({ category: u.category, code: u.unit?.unit_code })) &&
                !doneCodes.has(normaliseUnitCode(u.unit.unit_code)) &&
                !doingCodes.has(normaliseUnitCode(u.unit.unit_code))
              )
              .map((u: any) => ({ 
                code: u.unit.unit_code, 
                name: u.unit.unit_name, 
                category: u.category,
                offering: u.semester 
              }));

            const coreCount = notTaken.filter((u: any) => u.category === 'core' || u.category === 'major_core').length;
            const electiveCount = notTaken.filter((u: any) => u.category === 'elective' || u.category === 'prescribed_elective').length;
            const mpuCount = notTaken.filter((u: any) => u.category === 'mpu').length;
            const wilCount = notTaken.filter((u: any) => u.category === 'wil').length;

            // A planner slot counts from the student's intake, so for a September
            // intake slot 1 is Aug/Sep. Slots 3 and 4 are summer and winter already,
            // and calendarTermFor only converts the two semester slots.
            const intakeSemester = deriveSemesterFromMonth(activePlanner?.intake_month ?? 1);
            const termLabel = (slot: number) =>
              monthsOf(slot === 1 || slot === 2 ? calendarTermFor(slot, intakeSemester) : slot);

            return (
              <div className={`${styles.insightCard} ${styles.insightOrange}`}>
                <div className={styles.insightHead}>
                  <div>
                    <div className={styles.statLabel}>Not Yet Taken</div>
                    <div className={styles.insightValueRow}>
                      <span className={styles.statValue}>{notTaken.length}</span>
                      <span className={styles.statSub}>unit{notTaken.length !== 1 ? 's' : ''} remaining{showMpu ? '' : ' (MPU hidden)'}</span>
                    </div>
                  </div>
                  <div className={styles.insightPills}>
                    <span className={`${styles.pill} ${styles.pillRed}`}>Core {coreCount}</span>
                    <span className={`${styles.pill} ${styles.pillMuted}`}>Elective {electiveCount}</span>
                    {showMpu && <span className={`${styles.pill} ${styles.pillBlue}`}>MPU {mpuCount}</span>}
                    <span className={`${styles.pill} ${styles.suAlt}`}>WIL {wilCount}</span>
                  </div>
                </div>
                {notTaken.length === 0 ? (
                  <div className={styles.insightEmpty}>All planner units taken.</div>
                ) : (
                  <div className={styles.insightList}>
                    {notTaken.map((u: any) => (
                      <div key={u.code} className={styles.insightRow}>
                        <UnitLink code={u.code}><InlineCode red={u.category === 'core' || u.category === 'major_core'}>{u.code}</InlineCode></UnitLink>
                        <span className={styles.insightRowName}>{u.name}</span>
                        <span className={styles.insightRowMeta}>{termLabel(u.offering)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}

            {/* Currently Enrolled */}
            {(() => {
              const courseList: any[] = scrapedStudent?.student?.courseList ?? [];
              const mpuCourseList: any[] = dashboardData.mpuCourseList ?? [];
              const seen = new Set<string>();
              const currentlyEnrolled = [...courseList, ...mpuCourseList].filter((c) => {
                if (c.status !== 'Current' || seen.has(c.courseId)) return false;
                if (!showMpu && isMpuUnit(c)) return false;
                seen.add(c.courseId);
                return true;
              });
              const totalCredits = currentlyEnrolled.reduce((sum: number, c: any) => sum + (c.credits || 0), 0);
              return (
                <div className={`${styles.insightCard} ${styles.insightBlue}`}>
                  <div className={styles.insightHead}>
                    <div>
                      <div className={styles.statLabel}>Currently Enrolled</div>
                      <div className={styles.insightValueRow}>
                        <span className={styles.statValue}>{currentlyEnrolled.length}</span>
                        <span className={styles.statSub}>{totalCredits} credits this term</span>
                      </div>
                    </div>
                    <div className={styles.insightPills}>
                      <span className={`${styles.pill} ${styles.pillBlue}`}>In progress</span>
                    </div>
                  </div>
                  {currentlyEnrolled.length === 0 ? (
                    <div className={styles.insightEmpty}>No units currently enrolled.</div>
                  ) : (
                    <div className={styles.insightList}>
                      {currentlyEnrolled.map((c: any) => (
                        <div key={c.courseId} className={styles.insightRow}>
                          <UnitLink code={c.courseId}><InlineCode>{c.courseId}</InlineCode></UnitLink>
                          <span className={styles.insightRowName}>{c.courseTitle}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
          </div>
          )}

          {resultTab === 'graduation' && (
          <div className={styles.resultTabPanel}>
          <div className={styles.sectionTitle}>Graduation Check</div>
          {(() => {
              const activePlanner = selectedPlannerIdx === -1 ? manualPlanner : dashboardData?.planners?.[selectedPlannerIdx];
              if (!activePlanner) return (
                <div className={styles.gradMuted}>Select a planner to run the graduation check.</div>
              );

              const allTranscriptUnits = [...(scrapedStudent?.student?.courseList ?? []), ...(dashboardData?.mpuCourseList ?? [])];

              // One shared audit (core/services/graduation) decides the verdict, so this tab and the
              // copilot cannot disagree. Credits come from the same source as the identity card: the
              // portal's enrolment figure, or the import's sum.
              const audit = auditGraduation(activePlanner, allTranscriptUnits, {
                creditsCompleted: scrapedStudent?.student?.creditsCompleted ?? 0,
                creditsRequired: scrapedStudent?.student?.creditsRequired || 300,
              });
              const {
                eligible: isEligible,
                creditsCompleted,
                creditsRequired,
                creditsOk,
                coreMissing,
                prescribedMissing,
                bars: creditBars,
              } = audit;
              const creditPct = Math.min((creditsCompleted / creditsRequired) * 100, 100);

              // Requirements that are not a named core/major/prescribed unit
              const otherRows: { key: string; label: string; detail: string; bad: boolean }[] = [];
              if (audit.wilMissing) otherRows.push({ key: 'wil', label: 'Work placement (WIL)', detail: `${audit.wilMissing.code} not yet passed`, bad: true });
              if (audit.electiveShortfallUnits > 0) otherRows.push({ key: 'elective', label: 'Electives', detail: `${audit.electiveShortfallUnits} more elective unit(s) needed`, bad: true });
              if (audit.inProgress.length > 0) otherRows.push({ key: 'progress', label: 'Still in progress', detail: audit.inProgress.join(', '), bad: false });
              if (audit.concededPasses.length > 0) {
                otherRows.push({
                  key: 'conceded',
                  label: 'Conceded Passes',
                  detail: `${audit.concededPasses.join(', ')} (${audit.concededPasses.length} of the 1 allowed for graduation)`,
                  bad: audit.concededOverLimit,
                });
              }

              return (
                <div className={styles.gradStack}>
                <div className={`${styles.gradCard} ${isEligible ? styles.gradCardOk : ''}`}>
                  <div className={styles.gradHead}>
                    <div
                      className={styles.gradTitle}
                      style={{ color: isEligible ? 'var(--accent-green)' : 'var(--accent-red)' }}
                    >
                      {isEligible ? 'ELIGIBLE' : 'INELIGIBLE'}
                    </div>
                    <p className={styles.gradLead}>
                      {isEligible
                        ? 'Core, prescribed electives, work placement, elective and credit requirements are met for this planner.'
                        : `Still outstanding against this planner: ${audit.reasons.join('; ')}.`}
                    </p>
                  </div>

                  <div className={styles.gradBody}>
                    {creditBars.length > 0 ? (
                      creditBars.map((bar) => {
                        const barOk = bar.achieved >= bar.required;
                        const barPct = bar.required > 0 ? Math.min((bar.achieved / bar.required) * 100, 100) : 100;
                        return (
                          <div key={bar.key} className={styles.gradReq}>
                            <div className={styles.gradReqTop}>
                              <span className={styles.gradReqLabel}>{bar.label}</span>
                              <span className={`${styles.gradReqValue} ${barOk ? styles.gradOk : styles.gradWarn}`}>
                                {bar.achieved}/{bar.required} CP
                              </span>
                            </div>
                            <div className={styles.gradBar}>
                              <ProgressBar pct={barPct} color={barOk ? 'var(--accent-green)' : 'var(--accent-purple)'} />
                            </div>
                          </div>
                        );
                      })
                    ) : (
                      // No planner category ever recorded a _cp requirement (all four
                      // null): nothing to break down, so fall back to the original
                      // combined bar rather than showing an empty section.
                      <div className={styles.gradReq}>
                        <div className={styles.gradReqTop}>
                          <span className={styles.gradReqLabel}>Credits</span>
                          <span className={`${styles.gradReqValue} ${creditsOk ? styles.gradOk : styles.gradWarn}`}>
                            {creditsCompleted}/{creditsRequired} CP
                          </span>
                        </div>
                        <div className={styles.gradBar}>
                          <ProgressBar pct={creditPct} color={creditsOk ? 'var(--accent-green)' : 'var(--accent-purple)'} />
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                    <div className={styles.gradReqRow}>
                    <div className={`${styles.insightCard} ${coreMissing.length === 0 ? styles.insightGreen : styles.insightRed}`}>
                      <div className={styles.gradReqTop}>
                        <span className={styles.gradReqLabel}>Core & Major</span>
                        <span className={`${styles.gradReqValue} ${coreMissing.length === 0 ? styles.gradOk : styles.gradBad}`}>
                          {coreMissing.length === 0 ? 'Fulfilled' : `${coreMissing.length} Remaining`}
                        </span>
                      </div>
                      {coreMissing.length === 0 ? (
                        <div className={styles.insightEmpty}>All core and major units completed.</div>
                      ) : (
                        <div className={styles.insightList}>
                          {coreMissing.map((u: any) => (
                            <div key={u.code} className={styles.insightRow}>
                              <UnitLink code={u.code}><InlineCode red={true}>{u.code}</InlineCode></UnitLink>
                              <span className={styles.insightRowName}>{u.name || '—'}</span>
                              {u.semester != null && (
                                <span className={styles.insightRowMeta}>Sem {u.semester}</span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className={`${styles.insightCard} ${prescribedMissing.length === 0 ? styles.insightGreen : styles.insightYellow}`}>
                      <div className={styles.gradReqTop}>
                        <span className={styles.gradReqLabel}>Prescribed Electives</span>
                        <span className={`${styles.gradReqValue} ${prescribedMissing.length === 0 ? styles.gradOk : styles.gradWarn}`}>
                          {prescribedMissing.length === 0 ? 'Fulfilled' : `${prescribedMissing.length} Remaining`}
                        </span>
                      </div>
                      {prescribedMissing.length === 0 ? (
                        <div className={styles.insightEmpty}>All prescribed electives completed.</div>
                      ) : (
                        <div className={styles.insightList}>
                          {prescribedMissing.map((u: any) => (
                            <div key={u.code} className={styles.insightRow}>
                              <UnitLink code={u.code}><InlineCode red={false}>{u.code}</InlineCode></UnitLink>
                              <span className={styles.insightRowName}>{u.name || '—'}</span>
                              {u.semester != null && (
                                <span className={styles.insightRowMeta}>Sem {u.semester}</span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    </div>

                    {otherRows.length > 0 && (
                      <div className={`${styles.insightCard} ${otherRows.some((r) => r.bad) ? styles.insightRed : styles.insightYellow}`}>
                        <div className={styles.gradReqTop}>
                          <span className={styles.gradReqLabel}>Other requirements</span>
                        </div>
                        <div className={styles.insightList}>
                          {otherRows.map((r) => (
                            <div key={r.key} className={styles.insightRow} data-testid={`grad-other-${r.key}`}>
                              <span className={styles.insightRowName}>{r.label}</span>
                              <span className={styles.insightRowMeta}>{r.detail}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                </div>
              );
          })()}
          </div>
          )}

          {resultTab === 'units' && (
          <div className={styles.resultTabPanel}>
          {/* Units Outside Planner */}
          {(() => {
            const activePlanner = selectedPlannerIdx === -1 ? manualPlanner : dashboardData?.planners?.[selectedPlannerIdx];
            const plannerCodes = new Set(
              (activePlanner?.units ?? [])
                .map((u: any) => u.unit?.unit_code?.trim().toUpperCase())
                .filter(Boolean)
            );
            const allStudentUnits = [
              ...(scrapedStudent?.student?.courseList ?? []),
              ...(dashboardData?.mpuCourseList ?? []),
            ];
            const outsidePlanner = allStudentUnits.filter(
              (u) => u.courseId && !plannerCodes.has(u.courseId.trim().toUpperCase()) && (showMpu || !isMpuUnit(u))
            );
            if (outsidePlanner.length === 0) return null;
            return (
              <div style={{ marginBottom: 16 }}>
                <div className={styles.sectionTitle}>Units Outside Planner</div>
                <div className={styles.tableWrap}>
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th>Unit Code</th>
                        <th>Unit Name</th>
                        <th>Status</th>
                        <th>Grade</th>
                        <th>Term</th>
                      </tr>
                    </thead>
                    <tbody>
                      {outsidePlanner.map((u, i) => (
                        <tr key={i}>
                          <td><code className={styles.code}>{u.courseId}</code></td>
                          <td style={{ color: 'var(--text-muted)' }}>{u.courseTitle || '—'}</td>
                          <td>
                            <Badge
                              label={u.status}
                              cls={
                                u.status === 'Complete' ? 'badgeGreen'
                                : u.status === 'Current' ? 'badgeBlue'
                                : 'badgeYellow'
                              }
                            />
                          </td>
                          <td style={{ fontFamily: 'var(--font-mono)', fontSize: fs(11) }}>{u.grade || '—'}</td>
                          <td style={{ color: 'var(--text-muted)', fontSize: fs(11) }}>{u.term || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}

          {/* Dynamic Year-Semester Tables */}
          {(() => {
            const activePlanner = selectedPlannerIdx === -1 ? manualPlanner : dashboardData.planners?.[selectedPlannerIdx];
            const plannerUnits = (activePlanner?.units ?? [])
              .filter((u: any) => showMpu || !isMpuUnit({ category: u.category, code: u.unit?.unit_code }));
            return [...new Set<string>(
              plannerUnits.map((u: any) => `${u.year_level}-${u.semester}`)
            )].sort();
          })().map((key) => {
            const [yearStr, semStr] = key.split('-');
            const year = parseInt(yearStr);
            const sem  = parseInt(semStr);
            const units = getUnitsByYearSem(year, sem);
            const open  = openYears.has(key);

            // A group is "superseded" when the custom plan has taken over scheduling
            // from that semester onwards, i.e. all its units are Future (none Complete/Current).
            const superseded = customPlan !== null && customPlanStart !== null && (
              year > customPlanStart.year ||
              (year === customPlanStart.year && sem >= customPlanStart.semester)
            );

            return (
              <div
                key={key}
                style={{
                  marginBottom: 'var(--sem-card-gap, 8px)',
                  border: `1px solid ${superseded ? 'rgba(128,128,128,0.2)' : 'var(--panel-border)'}`,
                  borderRadius: 'var(--radius-card, 4px)',
                  background: 'var(--sem-card-bg, transparent)',
                  overflow: 'hidden',
                  opacity: superseded ? 0.38 : 1,
                  transition: 'opacity 0.2s',
                }}
              >
                <div onClick={() => toggleYearSem(key)} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 'var(--sem-head-pad, 8px 12px)', background: 'var(--sem-head-bg, var(--surface-bg))', cursor: 'pointer' }}>
                  <span style={{ transition: '0.15s', transform: open ? 'rotate(0deg)' : 'rotate(-90deg)' }}>▾</span>
                  <span style={{ fontSize: fs(11), fontFamily: 'var(--font-mono)', color: superseded ? 'var(--text-muted)' : 'var(--sem-head-color, var(--accent-blue))', fontWeight: 'var(--sem-head-weight, normal)' }}>
                    YEAR {year} · SEM {sem}
                  </span>
                  <span style={{ fontSize: fs(11), color: 'var(--text-muted)', marginLeft: 8 }}>{units.length} units</span>
                  {superseded && (
                    <span style={{ marginLeft: 'auto', fontSize: fs(10), color: 'var(--text-muted)', fontStyle: 'italic' }}>
                      superseded by custom plan
                    </span>
                  )}
                </div>
                {open && (
                  <div style={{ overflowX: 'auto' }}>
                    <table className={styles.table} style={{ tableLayout: 'fixed', width: '100%' }}>
                      <colgroup>
                        <col style={{ width: colWidth(110, 112) }} />
                        <col style={{ width: 'auto' }} />
                        <col style={{ width: colWidth(70, 72) }} />
                        <col style={{ width: colWidth(130, 124) }} />
                        <col style={{ width: colWidth(120, 156) }} />
                        <col style={{ width: colWidth(110, 104) }} />
                        <col style={{ width: colWidth(160, 140) }} />
                      </colgroup>
                      <thead>
                        <tr><th>Unit Code</th><th>Unit Name</th><th>Grade</th><th>Term</th><th>Type</th><th>Status</th><th>Prerequisites</th></tr>
                      </thead>
                      <tbody>
                        {units.map((u: any) => {
                          const isFailed = isFailingGrade(u.grade);
                          // REQ-FUN-404: highlight rows where prerequisites are unmet
                          const rowStyle: React.CSSProperties =
                            isFailed                       ? { background: 'rgba(var(--tint-red, 244,135,113),0.15)' } :
                            u.hasUnmetPrereqs              ? { background: 'rgba(var(--tint-red, 244,135,113),0.12)' } :
                            u.status === 'Current'         ? { background: 'rgba(111,191,115,0.12)' } :
                            (!u.grade || u.grade === '—')  ? { background: 'rgba(var(--tint-red, 244,135,113),0.08)' } :
                            {};
                          return (
                          <tr key={u.code} style={rowStyle}>
                            <td><UnitLink code={u.code}><InlineCode>{u.code}</InlineCode></UnitLink></td>
                            <td>{u.name}</td>
                            <td style={isFailed ? { color: 'var(--accent-red)', fontWeight: 600 } : undefined}>{u.grade}</td>
                            <td>{u.term}</td>
                            <td><Badge label={u.type} cls={u.typeClass as BadgeClass} /></td>
                            <td>{u.status}</td>
                            {/* REQ-FUN-404: prerequisites column */}
                            <td>
                              {u.prerequisites.length === 0 ? (
                                <span style={{ color: 'var(--text-muted)', fontSize: fs(11) }}>—</span>
                              ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                  {u.prerequisites.map((p: { code: string; name: string; met: boolean }) => (
                                    <span
                                      key={p.code}
                                      title={p.met ? `${p.code} — completed` : `${p.code} — NOT completed`}
                                      style={{
                                        display: 'inline-flex', alignItems: 'center', gap: 4,
                                        fontSize: fs(11), fontFamily: 'var(--font-mono)',
                                        color: p.met ? 'var(--accent-green)' : 'var(--accent-red)',
                                        fontWeight: p.met ? 400 : 600,
                                      }}
                                    >
                                      {p.met ? '✓' : '✗'} {p.code}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </td>
                          </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
          </div>
          )}

          {resultTab === 'pathway' && (
          <div className={styles.resultTabPanel}>
          {/* Student Pathway link */}
          {(() => {
            const activePlanner = selectedPlannerIdx === -1 ? manualPlanner : dashboardData?.planners?.[selectedPlannerIdx];
            const canOpen = Boolean(dashboardData && activePlanner);

            return (
              <div>
                <div className={styles.sectionTitle} style={{ marginTop: 20 }}>Student Pathway</div>

                <div style={{ background: 'var(--card-bg)', border: '1px solid var(--notice-border, rgba(var(--tint-red, 244,135,113),0.35))', borderRadius: radius(4), padding: 'var(--card-pad, 12px 14px)' }}>
                  <div style={{ fontSize: fs(12), color: 'var(--text-muted)', marginBottom: 10 }}>
                    {canOpen
                      ? customPlan
                        ? 'A pathway has been generated for this student.'
                        : 'Generate and edit a custom pathway for this student on the Student Pathway page.'
                      : 'Load a student first to open their pathway.'}
                  </div>
                  <button
                    className={styles.btnPrimary}
                    style={{ fontSize: fs(12) }}
                    onClick={() => router.push(panelToPath('pathway'))}
                    disabled={!canOpen}
                  >
                    Open Student Pathway
                  </button>
                </div>
              </div>
            );
          })()}
          </div>
          )}

          </div>
          </div>
        );
      })()}

      {/* Export Modal */}
      {showExportModal && dashboardData && scrapedStudent && (() => {
        const selectedPlanner = selectedPlannerIdx === -1 ? manualPlanner : dashboardData.planners[selectedPlannerIdx];
        const exportInput: Omit<ExportInput, 'options'> = {
          studentId: scrapedStudent.studentId,
          student: scrapedStudent.student,
          match: dashboardData.match,
          planner: {
            course: selectedPlanner.course,
            major: selectedPlanner.major ?? null,
            units: selectedPlanner.units,
            intakeMonth: selectedPlanner.intake_month ?? null,
          },
          completedCodes: dashboardData.completedCodes,
          intakeYear: selectedPlanner.intake_year ?? dashboardData.intakeYear,
          mpuCourseList: dashboardData.mpuCourseList ?? [],
          enrollmentMode: dataSource,
        };
        return <ExportModal exportInput={exportInput} onClose={() => setShowExportModal(false)} availableSections={isImported ? ['major_match', 'unit_plan', 'study_planner'] : undefined} />;
      })()}
    </div>
  );
}