import type { GarminZone, HealthSnapshot } from '../lib/types';

const ACRONYMS = new Set(['acwr', 'hrv', 'rhr', 'vo2', 'ftp', 'lthr', 'spo2', 'hr', 'pr']);

function scoreBarColor(v: number | null | undefined): string {
  if (v == null) return 'bg-[#85858b]/40';
  if (v >= 75) return 'bg-[#4cc38a]';
  if (v >= 50) return 'bg-[#d99b38]';
  if (v >= 25) return 'bg-[#FF5A36]';
  return 'bg-[#e5484d]';
}

function prettyEnum(s: string | null | undefined): string {
  if (!s) return '';
  const words = s.replace(/_/g, ' ').trim().toLowerCase().split(/\s+/);
  return words
    .map((word, idx) => {
      if (ACRONYMS.has(word)) return word.toUpperCase();
      if (idx === 0) return word.charAt(0).toUpperCase() + word.slice(1);
      return word;
    })
    .join(' ');
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

interface TrainingReadinessCardProps {
  health: HealthSnapshot | null;
  variant?: 'card' | 'section';
  footerNote?: string | null;
}

/** Training readiness section with six hairline factor bars (garmlink_readiness_get). */
export function TrainingReadinessCard({
  health,
  variant = 'section',
  footerNote = null,
}: TrainingReadinessCardProps) {
  const rd = health?.readiness;
  if (!rd || rd.score == null) return null;

  const factors: Array<[string, number | null]> = [
    ['Sleep score', rd.factors.sleep_score_pct],
    ['Recovery time', rd.factors.recovery_pct],
    ['HRV status', rd.factors.hrv_pct],
    ['Sleep history', rd.factors.sleep_history_pct],
    ['Stress history', rd.factors.stress_history_pct],
    ['Load ratio (ACWR)', rd.factors.acwr_pct],
  ];

  const isHighRecovery = rd.recovery_hours != null && rd.recovery_hours >= 36;
  const recoveryTone =
    rd.recovery_hours == null || rd.recovery_hours <= 0
      ? 'text-ink-muted'
      : isHighRecovery
        ? 'text-ink'
        : 'text-amber';

  const wrapperClass =
    variant === 'card'
      ? 'h-full rounded-2xl border border-hairline bg-surface p-6'
      : 'border-t border-hairline pt-8';

  return (
    <section className={wrapperClass} data-testid="training-readiness-card">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="text-xs font-medium text-ink-muted">Training readiness</div>
          <div className="mt-2 flex items-baseline gap-3">
            <span className="font-mono text-4xl font-medium tabular-nums text-ink">
              {rd.score}
            </span>
            <span className="font-mono text-sm tabular-nums text-ink-muted">/ 100</span>
            {rd.level && (
              <span className="text-sm font-medium text-ink-secondary">
                {prettyEnum(rd.level)}
              </span>
            )}
          </div>
          {rd.feedback && (
            <p className="mt-1 text-xs text-ink-muted">{prettyEnum(rd.feedback)}</p>
          )}
        </div>

        {rd.recovery_hours != null && (
          <div className="text-left sm:text-right">
            <div className="text-xs text-ink-muted">Est. recovery</div>
            <div className={`mt-1 inline-flex items-center gap-2 font-mono text-xl font-medium tabular-nums ${recoveryTone}`}>
              {isHighRecovery && (
                <span
                  className="h-2 w-2 shrink-0 rounded-full bg-danger"
                  aria-hidden="true"
                />
              )}
              <span>
                {rd.recovery_hours}
                <span className="ml-1 text-xs font-normal text-ink-muted">h</span>
              </span>
            </div>
          </div>
        )}
      </div>

      <div className="mt-6 grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
        {factors.map(([label, pct]) => {
          const clamped = Math.max(0, Math.min(100, pct ?? 0));
          return (
            <div key={label}>
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="text-ink-secondary">{label}</span>
                <span className="font-mono tabular-nums text-ink">
                  {pct != null ? `${pct}%` : '—'}
                </span>
              </div>
              <div className="h-1 w-full overflow-hidden rounded bg-[rgba(237,237,237,0.08)]">
                <div
                  className={`h-full w-full origin-left rounded transition-transform duration-300 ease-[var(--ease-rk)] ${scoreBarColor(pct)}`}
                  style={{ transform: `scaleX(${clamped / 100})` }}
                />
              </div>
            </div>
          );
        })}
      </div>

      {footerNote && (
        <div className="mt-5 border-t border-hairline pt-4 font-mono text-xs tabular-nums text-ink-muted">
          {footerNote}
        </div>
      )}
    </section>
  );
}

interface RollupTile {
  label: string;
  value: string;
  unit?: string;
  sub?: string;
}

/** Daily health rollup strip with balanced columns and zero orphan slots. */
export function DailyHealthRollupCard({ health }: { health: HealthSnapshot | null }) {
  if (!health) return null;
  const h = health;
  const fmtInt = (n: number) => n.toLocaleString('en-US');
  const tiles: RollupTile[] = [];

  if (h.stress_avg != null) {
    tiles.push({
      label: 'Stress',
      value: `${h.stress_avg}`,
      unit: '/ 100',
      sub: h.stress_max != null ? `Peak ${h.stress_max} / 100` : 'Daily avg',
    });
  }
  if (h.respiration_avg_sleep != null || h.respiration_avg_waking != null || h.respiration_avg != null) {
    const val = h.respiration_avg_sleep ?? h.respiration_avg;
    tiles.push({
      label: 'Respiration',
      value: val != null ? `${val}` : '—',
      unit: val != null ? 'brpm' : undefined,
      sub: h.respiration_avg_waking != null ? `Awake ${h.respiration_avg_waking} brpm` : 'Sleep avg',
    });
  }
  if (h.spo2_avg != null || h.spo2_avg_sleep != null) {
    const spo2Sub =
      h.spo2_date && h.spo2_date !== h.date
        ? `From ${formatShortDate(h.spo2_date)}`
        : h.spo2_latest != null
          ? `Latest ${h.spo2_latest}%`
          : h.spo2_avg_sleep != null
            ? 'Sleep avg'
            : 'Daily avg';
    tiles.push({
      label: 'SpO2',
      value: `${h.spo2_avg_sleep ?? h.spo2_avg}`,
      unit: '%',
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
      unit: 'kcal',
      sub:
        h.bmr_calories != null && h.active_calories != null
          ? `${fmtInt(h.active_calories)} active kcal`
          : 'Total kcal',
    });
  }
  if (h.floors != null) {
    tiles.push({
      label: 'Floors',
      value: `${h.floors}`,
      sub: 'Climbed',
    });
  }
  if (h.intensity_weekly_total != null) {
    tiles.push({
      label: 'Intensity',
      value: `${h.intensity_weekly_total}`,
      unit: 'min',
      sub: h.intensity_week_goal ? `Goal ${h.intensity_week_goal} min` : 'Weekly',
    });
  }
  if (tiles.length === 0) return null;

  // Fold baseline/energy stats when sparse or to avoid an orphan slot on a 4-col row
  const extras: RollupTile[] = [];
  if (h.resting_hr_avg_7d != null) {
    extras.push({
      label: '7-day RHR avg',
      value: `${h.resting_hr_avg_7d}`,
      unit: 'bpm',
      sub: 'Baseline resting HR',
    });
  }
  if (h.hrv_weekly_avg != null) {
    extras.push({
      label: '7-day HRV avg',
      value: `${h.hrv_weekly_avg}`,
      unit: 'ms',
      sub:
        h.hrv_baseline_low != null && h.hrv_baseline_high != null
          ? `Band ${h.hrv_baseline_low}–${h.hrv_baseline_high} ms`
          : '7-day average',
    });
  }
  if (h.bb_charged != null && h.bb_drained != null) {
    extras.push({
      label: 'Energy balance',
      value: `+${h.bb_charged} / −${h.bb_drained}`,
      sub: 'Charged · drained',
    });
  }

  if (tiles.length < 3) {
    tiles.push(...extras);
  } else if (tiles.length === 7 && extras.length > 0) {
    tiles.push(extras[0]);
  }

  const count = tiles.length;
  const gridColsClass =
    count === 1
      ? 'grid-cols-1'
      : count === 2
        ? 'grid-cols-2'
        : count === 3
          ? 'grid-cols-1 sm:grid-cols-3'
          : count === 4
            ? 'grid-cols-2 md:grid-cols-4'
            : count === 5
              ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5'
              : count === 6
                ? 'grid-cols-2 sm:grid-cols-3'
                : 'grid-cols-2 md:grid-cols-4';

  const shouldSpanFirst = count === 7;

  return (
    <section className="border-t border-hairline pt-8" data-testid="daily-health-rollup">
      <div className="mb-4 text-xs font-medium text-ink-muted">Daily vitals</div>
      <div className={`grid gap-x-8 gap-y-5 ${gridColsClass}`}>
        {tiles.map((t, idx) => (
          <div
            key={t.label}
            className={
              shouldSpanFirst && idx === 0
                ? 'col-span-2'
                : count === 5 && idx === 4
                  ? 'col-span-2 sm:col-span-2 lg:col-span-1'
                  : undefined
            }
          >
            <div className="text-xs text-ink-muted">{t.label}</div>
            <div className="mt-1 font-mono text-xl font-medium tabular-nums text-ink">
              {t.value}
              {t.unit && (
                <span className="ml-1 text-xs font-normal tabular-nums text-ink-muted">
                  {t.unit}
                </span>
              )}
            </div>
            {t.sub && (
              <div className="mt-1 text-xs tabular-nums text-ink-muted">{t.sub}</div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

const ZONE_COLORS = ['#85858b', '#4cc38a', '#7c93c3', '#d99b38', '#FF5A36'];
const ZONE_NAMES = ['Recovery', 'Aerobic base', 'Tempo', 'Threshold', 'VO2 max'];

export function ZoneRows({
  zones,
  unit,
  labeled = false,
}: {
  zones: GarminZone[];
  unit: string;
  labeled?: boolean;
}) {
  return (
    <div className="divide-y divide-hairline text-xs">
      {zones.map((z, i) => (
        <div key={z.zone} className="flex items-center justify-between py-3">
          <div className="flex items-center gap-2">
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: ZONE_COLORS[i % ZONE_COLORS.length] }}
            />
            <span className="font-medium text-ink">
              Zone {z.zone}
              {labeled ? ` · ${ZONE_NAMES[i] ?? ''}` : ''}
            </span>
          </div>
          <span className="font-mono tabular-nums text-ink-secondary">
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
  const hasPowerZones = Boolean(h.power_zones && h.power_zones.length > 0);
  const hasAny =
    h.lthr_bpm != null ||
    h.running_ftp_w != null ||
    h.fitness_age != null ||
    hasPowerZones;
  if (!hasAny) return null;

  return (
    <section className="border-t border-hairline pt-8" data-testid="garmin-physiology-card">
      <div className="mb-5 text-xs font-medium text-ink-muted">Threshold &amp; power profile</div>
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        <div
          className={
            hasPowerZones
              ? 'grid grid-cols-2 content-start gap-x-6 gap-y-6 lg:col-span-6'
              : 'grid grid-cols-2 content-start gap-x-8 gap-y-6 sm:grid-cols-4 lg:col-span-12'
          }
        >
          <div>
            <div className="text-xs text-ink-muted">Lactate threshold HR</div>
            <div className="mt-1 font-mono text-2xl font-medium tabular-nums text-ink">
              <span className={h.lthr_bpm != null ? 'text-ink' : 'text-ink-muted'}>
                {h.lthr_bpm ?? '—'}
              </span>
              {h.lthr_bpm != null && (
                <span className="ml-1 text-xs font-normal text-ink-muted">bpm</span>
              )}
            </div>
          </div>
          <div>
            <div className="text-xs text-ink-muted">Running FTP</div>
            <div className="mt-1 font-mono text-2xl font-medium tabular-nums text-ink">
              <span className={h.running_ftp_w != null ? 'text-ink' : 'text-ink-muted'}>
                {h.running_ftp_w ?? '—'}
              </span>
              {h.running_ftp_w != null && (
                <span className="ml-1 text-xs font-normal text-ink-muted">W</span>
              )}
            </div>
            {h.running_ftp_wkg != null && (
              <div className="mt-1 font-mono text-xs tabular-nums text-ink-muted">
                {h.running_ftp_wkg} W/kg
              </div>
            )}
          </div>
          <div>
            <div className="text-xs text-ink-muted">Fitness age</div>
            <div
              className={`mt-1 font-mono text-2xl font-medium tabular-nums ${
                h.fitness_age != null ? 'text-sage' : 'text-ink-muted'
              }`}
            >
              {h.fitness_age ?? '—'}
              {h.fitness_age != null && (
                <span className="ml-1 text-xs font-normal text-ink-muted">yrs</span>
              )}
            </div>
          </div>
          <div>
            <div className="text-xs text-ink-muted">Vigorous minutes</div>
            {(() => {
              const vigWeekly =
                (h as HealthSnapshot & { intensity_weekly_vigorous?: number | null })
                  .intensity_weekly_vigorous ?? null;
              const displayVal =
                vigWeekly ?? h.vigorous_minutes_avg ?? h.intensity_weekly_total ?? null;
              const unit =
                vigWeekly != null
                  ? 'min'
                  : h.vigorous_minutes_avg != null
                    ? 'min/day'
                    : h.intensity_weekly_total != null
                      ? 'min'
                      : '';
              const sub =
                vigWeekly != null && h.intensity_weekly_total != null
                  ? `${h.intensity_weekly_total}${h.intensity_week_goal ? ` / ${h.intensity_week_goal}` : ''} wk total`
                  : h.intensity_weekly_total != null && vigWeekly == null && h.vigorous_minutes_avg == null
                    ? h.intensity_week_goal
                      ? `Goal ${h.intensity_week_goal} wk total`
                      : 'Weekly total'
                    : null;
              return (
                <>
                  <div
                    className={`mt-1 font-mono text-2xl font-medium tabular-nums ${
                      displayVal != null ? 'text-ink' : 'text-ink-muted'
                    }`}
                  >
                    {displayVal ?? '—'}
                    {displayVal != null && unit && (
                      <span className="ml-1 text-xs font-normal text-ink-muted">{unit}</span>
                    )}
                  </div>
                  {sub && (
                    <div className="mt-1 font-mono text-xs tabular-nums text-ink-muted">{sub}</div>
                  )}
                </>
              );
            })()}
          </div>
        </div>
        {hasPowerZones && h.power_zones && (
          <div className="lg:col-span-6">
            <div className="mb-1 text-xs font-medium text-ink-secondary">Running power zones</div>
            <ZoneRows zones={h.power_zones} unit="W" />
          </div>
        )}
      </div>
    </section>
  );
}
