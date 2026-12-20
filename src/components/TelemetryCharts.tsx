import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';

interface ElevationProfileChartProps {
  profile?: number[];
  courseName: string;
  surface?: string;
  elevationGainFt?: number;
  distanceLabel?: string;
  distanceMi?: number;
}

interface ChartPoint {
  x: number;
  y: number;
  elev: number;
  idx: number;
}

function formatMiles(mi: number): string {
  if (!Number.isFinite(mi) || mi <= 0) return '0 mi';
  if (mi < 1) return `${mi.toFixed(2)} mi`;
  return `${mi.toFixed(1)} mi`;
}

function buildMonotonePath(points: { x: number; y: number }[]): string {
  const n = points.length;
  if (n === 0) return '';
  if (n === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  if (n === 2) {
    return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)} L ${points[1].x.toFixed(1)} ${points[1].y.toFixed(1)}`;
  }

  const dx: number[] = [];
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const d = points[i + 1].x - points[i].x;
    dx.push(d);
    slopes.push(d === 0 ? 0 : (points[i + 1].y - points[i].y) / d);
  }

  const tangents = new Array<number>(n).fill(0);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];

  for (let i = 1; i < n - 1; i++) {
    tangents[i] = slopes[i - 1] * slopes[i] <= 0 ? 0 : (slopes[i - 1] + slopes[i]) / 2;
  }

  // Fritsch-Carlson monotonicity clamp prevents curve overshoot on peaks and flat segments
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(slopes[i]) < 1e-9) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
      continue;
    }
    const a = tangents[i] / slopes[i];
    const b = tangents[i + 1] / slopes[i];
    const sumSq = a * a + b * b;
    if (sumSq > 9) {
      const scale = 3 / Math.sqrt(sumSq);
      tangents[i] = scale * a * slopes[i];
      tangents[i + 1] = scale * b * slopes[i];
    }
  }

  let path = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const step = dx[i] / 3;
    const cp1x = points[i].x + step;
    const cp1y = points[i].y + tangents[i] * step;
    const cp2x = points[i + 1].x - step;
    const cp2y = points[i + 1].y - tangents[i + 1] * step;
    path += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${points[i + 1].x.toFixed(1)} ${points[i + 1].y.toFixed(1)}`;
  }
  return path;
}

export function ElevationProfileChart({
  profile,
  courseName,
  surface,
  elevationGainFt,
  distanceLabel,
  distanceMi,
}: ElevationProfileChartProps) {
  const reactId = useId();
  const gradId = `rk-elev-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const containerRef = useRef<HTMLDivElement>(null);
  const [measuredWidth, setMeasuredWidth] = useState(640);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;

    const update = (next: number) => {
      if (next > 0) setMeasuredWidth(Math.max(240, Math.round(next)));
    };

    update(node.getBoundingClientRect().width);

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) update(entry.contentRect.width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const cleanProfile = useMemo(() => {
    if (!Array.isArray(profile)) return [];
    return profile.filter((v) => Number.isFinite(v));
  }, [profile]);

  const hasProfile = cleanProfile.length >= 2;
  const hasDistance = typeof distanceMi === 'number' && Number.isFinite(distanceMi) && distanceMi > 0;

  const stats = useMemo(() => {
    if (!hasProfile) {
      return { minE: 0, maxE: 0, cumulativeClimb: 0, isFlat: true, isTrack: false };
    }
    const minE = Math.min(...cleanProfile);
    const maxE = Math.max(...cleanProfile);
    let cumulativeClimb = 0;
    for (let i = 1; i < cleanProfile.length; i++) {
      const delta = cleanProfile[i] - cleanProfile[i - 1];
      if (delta > 0) cumulativeClimb += delta;
    }
    const isFlat = Math.abs(maxE - minE) < 1e-6;
    const isTrack =
      isFlat && (surface === 'track' || courseName.toLowerCase().includes('track') || elevationGainFt === 0);
    return { minE, maxE, cumulativeClimb, isFlat, isTrack };
  }, [hasProfile, cleanProfile, surface, courseName, elevationGainFt]);

  const width = measuredWidth;
  const height = width < 480 ? 184 : 220;
  const maxLabelChars = Math.max(String(Math.round(stats.maxE)).length, String(Math.round(stats.minE)).length) + 3;
  const padLeft = Math.max(52, Math.ceil(maxLabelChars * 7.6 + 12));
  const padRight = 16;
  const padTop = 28;
  const padBottom = 32;
  const plotW = Math.max(120, width - padLeft - padRight);
  const plotH = Math.max(80, height - padTop - padBottom);
  const baseLineY = padTop + plotH;

  const pts = useMemo<ChartPoint[]>(() => {
    if (!hasProfile) return [];
    const span = Math.max(stats.maxE - stats.minE, 8);
    return cleanProfile.map((elev, idx) => {
      const x = padLeft + (idx / (cleanProfile.length - 1)) * plotW;
      const y = stats.isFlat
        ? padTop + plotH * 0.72
        : padTop + plotH - ((elev - stats.minE) / span) * plotH;
      return { x, y, elev, idx };
    });
  }, [hasProfile, cleanProfile, stats, padLeft, padTop, plotW, plotH]);

  const peakPt = useMemo(() => {
    if (pts.length === 0) return null;
    let best = pts[0];
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].elev > best.elev) best = pts[i];
    }
    return best;
  }, [pts]);

  const linePath = useMemo(() => buildMonotonePath(pts), [pts]);
  const areaPath = useMemo(() => {
    if (pts.length < 2) return '';
    return `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${baseLineY.toFixed(1)} L ${pts[0].x.toFixed(1)} ${baseLineY.toFixed(1)} Z`;
  }, [linePath, pts, baseLineY]);

  const summaryText = stats.isFlat
    ? stats.isTrack
      ? `Flat track · ${Math.round(stats.minE)} ft · 0 ft climb`
      : `Flat · ${Math.round(stats.minE)} ft · 0 ft climb`
    : `${Math.round(stats.minE)}–${Math.round(stats.maxE)} ft · +${Math.round(stats.cumulativeClimb)} ft climb`;

  const finishText = hasDistance
    ? `Finish (${formatMiles(distanceMi!)})`
    : distanceLabel
      ? `Finish (${distanceLabel})`
      : 'Finish';
  const midText = hasDistance ? formatMiles(distanceMi! / 2) : 'Mid-course';

  const peakLabel = peakPt ? `Peak ${Math.round(peakPt.elev)} ft` : '';
  const peakHalfW = (peakLabel.length * 7.4) / 2;
  const clampedPeakX = peakPt
    ? Math.max(padLeft + peakHalfW, Math.min(width - padRight - peakHalfW, peakPt.x))
    : 0;

  const hoverPt = hoverIdx !== null && pts[hoverIdx] ? pts[hoverIdx] : null;
  const hoverDistText =
    hoverPt && pts.length > 1
      ? hasDistance
        ? formatMiles((hoverPt.idx / (pts.length - 1)) * distanceMi!)
        : `${Math.round((hoverPt.idx / (pts.length - 1)) * 100)}%`
      : '';
  const tooltipOnLeft = hoverPt ? hoverPt.x > padLeft + plotW * 0.65 : false;

  const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (pts.length < 2) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - rect.left;
    let bestIdx = 0;
    let bestDist = Math.abs(pts[0].x - relX);
    for (let i = 1; i < pts.length; i++) {
      const dist = Math.abs(pts[i].x - relX);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    setHoverIdx(bestIdx);
  };

  return (
    <div className="rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#19191b] p-5 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <h2 className="text-sm font-medium text-[#ededed]">Elevation profile</h2>
          <span className="text-xs text-[#85858b]">{courseName}</span>
        </div>
        {hasProfile && (
          <span className="font-mono text-xs tabular-nums text-[#a1a1a6]">{summaryText}</span>
        )}
      </div>

      <div ref={containerRef} className="relative w-full">
        {!hasProfile ? (
          <div className="flex h-[200px] items-center justify-center rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-4 text-center">
            <p className="text-xs text-[#85858b]">No elevation profile for this course</p>
          </div>
        ) : (
          <>
            <svg
              width={width}
              height={height}
              viewBox={`0 0 ${width} ${height}`}
              className="block w-full select-none touch-none"
              role="img"
              aria-label={`Elevation profile for ${courseName}`}
              onPointerMove={handlePointerMove}
              onPointerLeave={() => setHoverIdx(null)}
            >
              <defs>
                <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#FF5A36" stopOpacity="0.22" />
                  <stop offset="65%" stopColor="#FF5A36" stopOpacity="0.06" />
                  <stop offset="100%" stopColor="#FF5A36" stopOpacity="0" />
                </linearGradient>
              </defs>

              {/* Horizontal grid lines */}
              {!stats.isFlat && (
                <>
                  <line
                    x1={padLeft}
                    y1={padTop}
                    x2={width - padRight}
                    y2={padTop}
                    stroke="rgba(237,237,237,0.08)"
                    strokeDasharray="3 3"
                  />
                  <line
                    x1={padLeft}
                    y1={padTop + plotH / 2}
                    x2={width - padRight}
                    y2={padTop + plotH / 2}
                    stroke="rgba(237,237,237,0.05)"
                    strokeDasharray="3 3"
                  />
                </>
              )}
              <line
                x1={padLeft}
                y1={baseLineY}
                x2={width - padRight}
                y2={baseLineY}
                stroke="rgba(237,237,237,0.1)"
              />

              {/* Y-axis labels */}
              {stats.isFlat ? (
                <text
                  x={padLeft - 8}
                  y={pts[0].y + 4}
                  textAnchor="end"
                  fill="#85858b"
                  fontSize={12}
                  style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}
                >
                  {Math.round(stats.minE)} ft
                </text>
              ) : (
                <>
                  <text
                    x={padLeft - 8}
                    y={padTop + 4}
                    textAnchor="end"
                    fill="#85858b"
                    fontSize={12}
                    style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}
                  >
                    {Math.round(stats.maxE)} ft
                  </text>
                  <text
                    x={padLeft - 8}
                    y={padTop + plotH / 2 + 4}
                    textAnchor="end"
                    fill="#85858b"
                    fontSize={12}
                    style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}
                  >
                    {Math.round((stats.maxE + stats.minE) / 2)} ft
                  </text>
                  <text
                    x={padLeft - 8}
                    y={baseLineY + 4}
                    textAnchor="end"
                    fill="#85858b"
                    fontSize={12}
                    style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}
                  >
                    {Math.round(stats.minE)} ft
                  </text>
                </>
              )}

              {/* Area and smooth curve */}
              <path d={areaPath} fill={`url(#${gradId})`} />
              <path
                d={linePath}
                fill="none"
                stroke="#FF5A36"
                strokeWidth={1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />

              {/* Edge-safe peak anchor */}
              {peakPt && !stats.isFlat && (
                <g>
                  <circle cx={peakPt.x} cy={peakPt.y} r={3.5} fill="#FF5A36" stroke="#19191b" strokeWidth={1.5} />
                  {!hoverPt && (
                    <text
                      x={clampedPeakX}
                      y={Math.max(12, peakPt.y - 10)}
                      textAnchor="middle"
                      fill="#ededed"
                      fontSize={12}
                      style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}
                    >
                      {peakLabel}
                    </text>
                  )}
                </g>
              )}

              {/* Start & finish markers */}
              <circle cx={pts[0].x} cy={pts[0].y} r={3} fill="#ededed" stroke="#19191b" strokeWidth={1.5} />
              <circle
                cx={pts[pts.length - 1].x}
                cy={pts[pts.length - 1].y}
                r={3}
                fill="#ededed"
                stroke="#19191b"
                strokeWidth={1.5}
              />

              {/* Hover crosshair & active marker */}
              {hoverPt && (
                <g>
                  <line
                    x1={hoverPt.x}
                    y1={padTop}
                    x2={hoverPt.x}
                    y2={baseLineY}
                    stroke="rgba(237,237,237,0.22)"
                    strokeDasharray="3 3"
                  />
                  <circle cx={hoverPt.x} cy={hoverPt.y} r={4.5} fill="#FF5A36" stroke="#19191b" strokeWidth={1.5} />
                </g>
              )}

              {/* X-axis distance labels */}
              <text
                x={pts[0].x}
                y={height - 8}
                textAnchor="start"
                fill="#85858b"
                fontSize={12}
                style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}
              >
                0 mi
              </text>
              {width >= 420 && (
                <text
                  x={padLeft + plotW / 2}
                  y={height - 8}
                  textAnchor="middle"
                  fill="#85858b"
                  fontSize={12}
                  style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}
                >
                  {midText}
                </text>
              )}
              <text
                x={pts[pts.length - 1].x}
                y={height - 8}
                textAnchor="end"
                fill="#85858b"
                fontSize={12}
                style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}
              >
                {finishText}
              </text>
            </svg>

            {hoverPt && (
              <div
                className="pointer-events-none absolute z-10 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#232325] px-3 py-2 font-mono text-xs tabular-nums text-[#ededed]"
                style={{
                  top: Math.max(4, Math.min(baseLineY - 40, hoverPt.y - 36)),
                  left: tooltipOnLeft ? hoverPt.x - 12 : hoverPt.x + 12,
                  transform: tooltipOnLeft ? 'translateX(-100%)' : 'none',
                }}
              >
                <div className="text-[#ededed]">{Math.round(hoverPt.elev)} ft</div>
                <div className="text-[#a1a1a6]">{hoverDistText}</div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
