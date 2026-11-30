/** @jest-environment jsdom */
// ============================================================
// The Head of Department report's Optional column: the free-elective seats a HoD could trim, after the
// returning rate, blank when there are none, and "–" for runs saved before the share was recorded.
// ============================================================

import { render, screen, within } from '@testing-library/react';
import ReportPage from '@/app/(pages)/class-estimation/report/page';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a>,
}));

const unit = (unitCode: string, headcount: number, fromFreeElectives?: number) => ({
  unitCode, unitName: `Unit ${unitCode}`, fromNamedPicks: headcount, fromElectives: fromFreeElectives ?? 0,
  fromNewIntake: 0, projected: headcount, headcount, ...(fromFreeElectives === undefined ? {} : { fromFreeElectives }),
});

const run = {
  id: 'r1', createdAt: '2026-11-30T00:00:00Z', label: null, course: 'Bachelor of Computer Science',
  targetYear: 2027, targetSemester: 1, loadCap: 4, retentionRate: 0.5, newIntake: 0, source: 'import',
  studentCount: 300, groupCount: 200, commonCoreCount: 0, unitCount: 3, totalHeadcount: 80,
  units: [unit('COS10022', 37, 25.6), unit('COS10009', 40, 0), unit('OLD10001', 3)],
};

beforeEach(() => {
  global.fetch = jest.fn(async (url: RequestInfo | URL) => ({
    ok: true,
    json: async () => (String(url).endsWith('/runs') ? { runs: [run] } : run),
  })) as unknown as typeof fetch;
});

test('the Optional column shows trimmable seats after the returning rate', async () => {
  render(<ReportPage />);
  const row = async (code: string) => (await screen.findByText(code)).closest('.rowGroup') as HTMLElement;

  expect(await screen.findByText('Optional')).toBeInTheDocument();
  expect(within(await row('COS10022')).getByText('13')).toBeInTheDocument(); // 25.6 x 50%, rounded
  expect(within(await row('COS10009')).queryByText('0')).toBeNull();          // nothing optional: blank
  expect(within(await row('OLD10001')).getByText('–')).toBeInTheDocument();    // saved before it was recorded
});
