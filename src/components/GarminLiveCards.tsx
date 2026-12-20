import type { GarminZone, HealthSnapshot } from '../lib/types';

function scoreBarColor(v: number | null | undefined): string {
  if (v == null) return 'bg-white/15';
  if (v >= 75) return 'bg-[#34C77B]';
  if (v >= 50) return 'bg-[#7C93C3]';
  if (v >= 25) return 'bg-[#F0A535]';
  return 'bg-[#FF5A36]';
}

function prettyEnum(s: string | null | undefined): string {
  if (!s) return '';
  return s
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Calm Training Readiness section with six hairline factor bars (garmlink_readiness_get). */
export function TrainingReadinessCard({ health }: { health: HealthSnapshot | null }) {
  const rd = health?.readiness;
  if (!rd || rd.score == null) return null;

  const factors: Array<[string, number | null]> = [
    ['Sleep Score', rd.factors.sleep_score_pct],
    ['Recovery Time', rd.factors.recovery_pct],
    ['HRV Status', rd.factors.hrv_pct],
    ['Sleep History', rd.factors.sleep_history_pct],
    ['Stress History', rd.factors.stress_history_pct],
    ['Load Ratio (ACWR)', rd.factors.acwr_pct],
  ];

  return (
    <section
      className="border-t border-white/[0.07] pt-7"
      data-testid="training-readiness-card"
    >
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">
            Training Readiness
          </div>
          <div className="mt-1.5 flex items-baseline gap-3">
            <span className="font-mono text-4xl font-semibold tabular-nums tracking-tight text-[#F5F5F7]">
              {rd.score}
            </span>
            <span className="text-sm text-[#71717A]">/ 100</span>
            {rd.level && (
              <span className="text-sm font-medium text-[#A1A1AA]">
                {prettyEnum(rd.level)}
              </span>
            )}
          </div>
          {rd.feedback && (
            <p className="mt-1 text-xs text-[#71717A]">{prettyEnum(rd.feedback)}</p>
          )}
        </div>

        {rd.recovery_hours != null && (
          <div className="text-left sm:text-right">
            <div className="text-[11px] text-[#71717A]">Est. Recovery</div>
            <div className="mt-0.5 font-mono text-xl font-semibold tabular-nums text-[#F0A535]">
              {rd.recovery_hours}
              <span className="ml-1 text-xs font-normal text-[#71717A]">hrs</span>
            </div>
          </div>
        )}
      </div>

      <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-4">
        {factors.map(([label, pct]) => (
          <div key={label}>
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="text-[#A1A1AA]">{label}</span>
              <span className="font-mono tabular-nums text-[#F5F5F7]">
                {pct != null ? `${pct}%` : '—'}
              </span>
            </div>
            <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/[0.08]">
              <div
                className={`h-full rounded-full transition-all duration-500 ${scoreBarColor(pct)}`}
                style={{ width: `${Math.max(0, Math.min(100, pct ?? 0))}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Daily health rollup strip: hairline columns, zero box soup. */
export function DailyHealthRollupCard({ health }: { health: HealthSnapshot | null }) {
  if (!health) return null;
  const h = health;
  const fmtInt = (n: number) => n.toLocaleString('en-US');
  const tiles: Array<{ label: string; value: string; sub?: string }> = [];

  if (h.stress_avg != null) {
    tiles.push({
      label: 'Stress',
      value: `${h.stress_avg}`,
      sub: h.stress_max != null ? `Peak ${h.stress_max}` : 'Daily avg',
    });
  }
  if (h.respiration_avg_sleep != null || h.respiration_avg_waking != null || h.respiration_avg != null) {
    const val = h.respiration_avg_sleep ?? h.respiration_avg;
    tiles.push({
      label: 'Respiration',
      value: val != null ? `${val} brpm` : '—',
      sub: h.respiration_avg_waking != null ? `Awake ${h.respiration_avg_waking}` : 'Sleep avg',
    });
  }
  if (h.spo2_avg != null || h.spo2_avg_sleep != null) {
    const spo2Sub =
      h.spo2_date && h.spo2_date !== h.date
        ? `From ${h.spo2_date}`
        : h.spo2_latest != null
          ? `Latest ${h.spo2_latest}%`
          : h.spo2_avg_sleep != null
            ? 'Sleep avg'
            : 'Daily avg';
    tiles.push({
      label: 'SpO2',
      value: `${h.spo2_avg_sleep ?? h.spo2_avg}%`,
      sub: spo2Sub,
    });
  }
  if (h.steps != null) {
    tiles.push({
      label: 'Steps',
      value: fmtInt(h.steps),
      sub: h.step_goal ? `${Math.round((h.steps / h.step_goal) * 100)}% of goal` : 'Today',
    });
  }
  if (h.calories_total != null) {
    tiles.push({
      label: 'Calories',
      value: fmtInt(h.calories_total),
      sub:
        h.bmr_calories != null && h.active_calories != null
          ? `${fmtInt(h.active_calories)} active`
          : 'Total kcal',
    });
  }
  if (h.floors != null) {
    tiles.push({ label: 'Floors', value: `${h.floors}`, sub: 'Climbed' });
  }
  if (h.intensity_weekly_total != null) {
    tiles.push({
      label: 'Intensity',
      value: `${h.intensity_weekly_total}m`,
      sub: h.intensity_week_goal ? `Goal ${h.intensity_week_goal}m` : 'Weekly',
    });
  }
  if (tiles.length === 0) return null;

  // Avoid rendering a lonely single-tile row; fold Body Battery wake/peak + RHR avg when sparse
  if (tiles.length < 3) {
    if (h.resting_hr_avg_7d != null) {
      tiles.push({ label: '7-Day RHR Avg', value: `${h.resting_hr_avg_7d} bpm`, sub: 'Baseline resting HR' });
    }
    if (h.hrv_weekly_avg != null) {
      tiles.push({
        label: '7-Day HRV Avg',
        value: `${h.hrv_weekly_avg} ms`,
        sub:
          h.hrv_baseline_low != null && h.hrv_baseline_high != null
            ? `Band ${h.hrv_baseline_low}–${h.hrv_baseline_high}`
            : '7-day average',
      });
    }
    if (h.bb_charged != null && h.bb_drained != null) {
      tiles.push({ label: 'Energy Balance', value: `+${h.bb_charged} / −${h.bb_drained}`, sub: 'Battery charged · drained' });
    }
  }

  return (
    <section
      className="border-t border-white/[0.07] pt-7"
      data-testid="daily-health-rollup"
    >
      <div className="mb-4 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">
        Daily Vitals
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-x-8 gap-y-5">
        {tiles.map((t) => (
          <div key={t.label}>
            <div className="text-[11px] text-[#71717A]">{t.label}</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#F5F5F7]">
              {t.value}
            </div>
            {t.sub && <div className="mt-0.5 text-[11px] text-[#52525B]">{t.sub}</div>}
          </div>
        ))}
      </div>
    </section>
  );
}

const ZONE_COLORS = ['#71717A', '#34C77B', '#7C93C3', '#F0A535', '#FF5A36'];
const ZONE_NAMES = ['Recovery', 'Aerobic Base', 'Tempo', 'Threshold', 'VO2 Max'];

export function ZoneRows({ zones, unit, labeled = false }: { zones: GarminZone[]; unit: string; labeled?: boolean }) {
  return (
    <div className="divide-y divide-white/[0.06] text-xs">
      {zones.map((z, i) => (
        <div key={z.zone} className="flex items-center justify-between py-2.5">
          <div className="flex items-center gap-2.5">
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: ZONE_COLORS[i % ZONE_COLORS.length] }}
            />
            <span className="font-medium text-[#E4E4E7]">
              Zone {z.zone}
              {labeled ? ` · ${ZONE_NAMES[i] ?? ''}` : ''}
            </span>
          </div>
          <span className="font-mono tabular-nums text-[#A1A1AA]">
            {z.low ?? '—'}
            {z.high != null ? `–${z.high}` : '+'} {unit}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Lactate threshold, running FTP, running power zones and fitness age. */
export function GarminPhysiologyCard({ health }: { health: HealthSnapshot | null }) {
  if (!health) return null;
  const h = health;
  const hasAny =
    h.lthr_bpm != null ||
    h.running_ftp_w != null ||
    h.fitness_age != null ||
    (h.power_zones?.length ?? 0) > 0;
  if (!hasAny) return null;

  return (
    <section
      className="border-t border-white/[0.07] pt-7"
      data-testid="garmin-physiology-card"
    >
      <div className="mb-5 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">
        Threshold &amp; Power Profile
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-6 grid grid-cols-2 gap-x-6 gap-y-6 content-start">
          <div>
            <div className="text-[11px] text-[#71717A]">Lactate Threshold HR</div>
            <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#F5F5F7]">
              {h.lthr_bpm ?? '—'}
              {h.lthr_bpm != null && <span className="ml-1 text-xs font-normal text-[#71717A]">bpm</span>}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#71717A]">Running FTP</div>
            <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#F5F5F7]">
              {h.running_ftp_w ?? '—'}
              {h.running_ftp_w != null && <span className="ml-1 text-xs font-normal text-[#71717A]">W</span>}
            </div>
            {h.running_ftp_wkg != null && (
              <div className="mt-0.5 font-mono text-[11px] text-[#71717A]">{h.running_ftp_wkg} W/kg</div>
            )}
          </div>
          <div>
            <div className="text-[11px] text-[#71717A]">Fitness Age</div>
            <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#34C77B]">
              {h.fitness_age ?? '—'}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#71717A]">Vigorous Minutes / Day</div>
            <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#F5F5F7]">
              {h.vigorous_minutes_avg ?? '—'}
            </div>
          </div>
        </div>
        {h.power_zones && h.power_zones.length > 0 && (
          <div className="lg:col-span-6">
            <div className="mb-1 text-xs font-medium text-[#A1A1AA]">Running Power Zones</div>
            <ZoneRows zones={h.power_zones} unit="W" />
          </div>
        )}
      </div>
    </section>
  );
}
