import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';

import type { ActivitySplitRow, ActivityTimeseriesPoint, RouteTrackPoint } from '../lib/watchData';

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

// ── Zero-Dependency GPS Route Map (Monochrome OSM tiles + SVG fallback) ────

function latLngToWorldPx(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const scale = 256 * Math.pow(2, zoom);
  const sinLat = Math.max(-0.9999, Math.min(0.9999, Math.sin((lat * Math.PI) / 180)));
  const x = ((lng + 180) / 360) * scale;
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return { x, y };
}

export function ActivityRouteMap({
  routeTrack,
  timeseries,
  splits = [],
}: {
  routeTrack?: RouteTrackPoint[];
  timeseries: ActivityTimeseriesPoint[];
  splits?: ActivitySplitRow[];
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  const [tileErrors, setTileErrors] = useState<Record<string, boolean>>({});
  const [refErrors, setRefErrors] = useState<Record<string, boolean>>({});
  const height = 240;

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const update = (w: number) => {
      if (w > 0) setWidth(Math.max(240, Math.round(w)));
    };
    update(node.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      if (entries[0]) update(entries[0].contentRect.width);
    });
    ro.observe(node);
    return () => ro.disconnect();
  }, []);

  const gpsPoints = useMemo(() => {
    if (routeTrack && routeTrack.length >= 2) {
      const valid = routeTrack
        .filter(
          (p) =>
            p != null &&
            Number.isFinite(p.lat) &&
            Number.isFinite(p.lon) &&
            Math.abs(p.lat) <= 90 &&
            Math.abs(p.lon) <= 180
        )
        .map((p) => ({ lat: p.lat, lng: p.lon }));
      if (valid.length >= 2) return valid;
    }
    return timeseries
      .filter(
        (p): p is ActivityTimeseriesPoint & { lat: number; lng: number } =>
          p.lat !== null && p.lng !== null && Number.isFinite(p.lat) && Number.isFinite(p.lng)
      )
      .map((p) => ({ lat: p.lat, lng: p.lng }));
  }, [routeTrack, timeseries]);

  const mapData = useMemo(() => {
    if (gpsPoints.length < 2) return null;
    let minLat = gpsPoints[0].lat;
    let maxLat = gpsPoints[0].lat;
    let minLng = gpsPoints[0].lng;
    let maxLng = gpsPoints[0].lng;
    for (const p of gpsPoints) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lng < minLng) minLng = p.lng;
      if (p.lng > maxLng) maxLng = p.lng;
    }

    // Fit route tightly (~75% of viewport, ~12.5% padding each side) using continuous zoom
    const padX = width * 0.125;
    const padY = height * 0.125;
    const innerW = Math.max(80, width - padX * 2);
    const innerH = Math.max(80, height - padY * 2);
    const p0 = latLngToWorldPx(maxLat, minLng, 0);
    const p1 = latLngToWorldPx(minLat, maxLng, 0);
    const spanX0 = Math.max(1e-7, Math.abs(p1.x - p0.x));
    const spanY0 = Math.max(1e-7, Math.abs(p1.y - p0.y));
    const fitZoom = Math.max(
      9,
      Math.min(17.5, Math.min(Math.log2(innerW / spanX0), Math.log2(innerH / spanY0)))
    );

    const centerLat = (minLat + maxLat) / 2;
    const centerLng = (minLng + maxLng) / 2;
    const centerPx = latLngToWorldPx(centerLat, centerLng, fitZoom);
    const leftWorld = centerPx.x - width / 2;
    const topWorld = centerPx.y - height / 2;

    const toSvg = (lat: number, lng: number) => {
      const wp = latLngToWorldPx(lat, lng, fitZoom);
      return { x: wp.x - leftWorld, y: wp.y - topWorld };
    };

    const svgPts = gpsPoints.map((p) => toSvg(p.lat, p.lng));
    const poly = svgPts.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
    const startPt = svgPts[0];
    const endPt = svgPts[svgPts.length - 1];

    const cumLen: number[] = [0];
    for (let i = 1; i < svgPts.length; i++) {
      cumLen.push(
        cumLen[i - 1] + Math.hypot(svgPts[i].x - svgPts[i - 1].x, svgPts[i].y - svgPts[i - 1].y)
      );
    }
    const totalLen = cumLen[cumLen.length - 1];
    const pointAtFrac = (frac: number) => {
      if (totalLen <= 0) {
        return svgPts[Math.min(svgPts.length - 1, Math.round(frac * (svgPts.length - 1)))];
      }
      const target = frac * totalLen;
      let idx = 1;
      while (idx < cumLen.length - 1 && cumLen[idx] < target) idx++;
      const prev = cumLen[idx - 1];
      const seg = cumLen[idx] - prev;
      const t = seg > 0 ? (target - prev) / seg : 0;
      return {
        x: svgPts[idx - 1].x + (svgPts[idx].x - svgPts[idx - 1].x) * t,
        y: svgPts[idx - 1].y + (svgPts[idx].y - svgPts[idx - 1].y) * t,
      };
    };

    const isNearEndpoint = (pt: { x: number; y: number }) =>
      Math.hypot(pt.x - startPt.x, pt.y - startPt.y) < 18 ||
      Math.hypot(pt.x - endPt.x, pt.y - endPt.y) < 18;

    const mileMarkers: Array<{ label: string; x: number; y: number }> = [];
    let cumMi = 0;
    let nextMile = 1;
    const totalMi = splits.reduce((acc, s) => acc + s.distance_mi, 0);
    for (let si = 0; si < splits.length; si++) {
      const s = splits[si];
      cumMi += s.distance_mi;
      if (cumMi >= nextMile && totalMi > 0) {
        const nextSplit = splits[si + 1];
        const pt =
          nextSplit &&
          s.distance_mi <= 1.25 &&
          nextSplit.start_lat !== null &&
          nextSplit.start_lng !== null
            ? toSvg(nextSplit.start_lat, nextSplit.start_lng)
            : pointAtFrac(Math.min(1, cumMi / totalMi));
        if (pt && !isNearEndpoint(pt)) {
          mileMarkers.push({ label: String(nextMile), x: pt.x, y: pt.y });
        }
        nextMile += 1;
      }
    }

    // Esri World Dark Gray native max zoom is 16; scale smoothly above z=16
    const tileZoom = Math.min(16, Math.max(9, Math.round(fitZoom)));
    const tileScale = Math.pow(2, fitZoom - tileZoom);
    const tilePx = 256 * tileScale;
    const maxTileIdx = Math.pow(2, tileZoom) - 1;
    const tx0 = Math.max(0, Math.floor(leftWorld / tilePx));
    const tx1 = Math.min(maxTileIdx, Math.floor((leftWorld + width) / tilePx));
    const ty0 = Math.max(0, Math.floor(topWorld / tilePx));
    const ty1 = Math.min(maxTileIdx, Math.floor((topWorld + height) / tilePx));
    const tiles: Array<{
      key: string;
      baseUrl: string;
      refUrl: string;
      left: number;
      top: number;
      size: number;
    }> = [];
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let ty = ty0; ty <= ty1; ty++) {
        const key = `${tileZoom}/${ty}/${tx}`;
        tiles.push({
          key,
          baseUrl: `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/${tileZoom}/${ty}/${tx}`,
          refUrl: `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/${tileZoom}/${ty}/${tx}`,
          left: tx * tilePx - leftWorld,
          top: ty * tilePx - topWorld,
          size: tilePx + 0.5,
        });
      }
    }

    return {
      poly,
      start: startPt,
      end: endPt,
      mileMarkers,
      tiles,
    };
  }, [gpsPoints, splits, width]);

  if (!mapData) return null;

  return (
    <div
      ref={containerRef}
      className="relative w-full overflow-hidden rounded-xl border border-white/[0.08] bg-[#0f0f10]"
      style={{ height }}
      aria-label="GPS route map"
    >
      <div
        className="pointer-events-none absolute inset-0 opacity-20"
        style={{
          backgroundImage:
            'linear-gradient(to right, rgba(237,237,237,0.08) 1px, transparent 1px), linear-gradient(to bottom, rgba(237,237,237,0.08) 1px, transparent 1px)',
          backgroundSize: '32px 32px',
        }}
      />

      {/* Esri World Dark Gray Base + subtle Reference labels (natively dark graphite) */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          filter: 'brightness(95%) contrast(108%)',
        }}
      >
        {mapData.tiles.map(
          (t) =>
            !tileErrors[t.key] && (
              <img
                key={t.key}
                src={t.baseUrl}
                alt=""
                draggable={false}
                referrerPolicy="no-referrer"
                onError={() => setTileErrors((prev) => ({ ...prev, [t.key]: true }))}
                className="pointer-events-none absolute select-none"
                style={{
                  width: t.size,
                  height: t.size,
                  maxWidth: 'none',
                  maxHeight: 'none',
                  left: t.left,
                  top: t.top,
                }}
              />
            )
        )}
      </div>
      <div className="pointer-events-none absolute inset-0 opacity-70">
        {mapData.tiles.map(
          (t) =>
            !tileErrors[t.key] &&
            !refErrors[t.key] && (
              <img
                key={`ref-${t.key}`}
                src={t.refUrl}
                alt=""
                draggable={false}
                referrerPolicy="no-referrer"
                onError={() => setRefErrors((prev) => ({ ...prev, [t.key]: true }))}
                className="pointer-events-none absolute select-none"
                style={{
                  width: t.size,
                  height: t.size,
                  maxWidth: 'none',
                  maxHeight: 'none',
                  left: t.left,
                  top: t.top,
                }}
              />
            )
        )}
      </div>

      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="pointer-events-none absolute inset-0 block"
      >
        <polyline
          points={mapData.poly}
          fill="none"
          stroke="#0f0f10"
          strokeOpacity={0.85}
          strokeWidth={5.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <polyline
          points={mapData.poly}
          fill="none"
          stroke="#FF5A36"
          strokeWidth={2.75}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {mapData.mileMarkers.map((m) => (
          <g key={m.label}>
            <circle cx={m.x} cy={m.y} r={8} fill="#141415" stroke="rgba(237,237,237,0.35)" strokeWidth={1} />
            <text
              x={m.x}
              y={m.y + 3.5}
              textAnchor="middle"
              fill="#ededed"
              fontSize={9}
              style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}
            >
              {m.label}
            </text>
          </g>
        ))}
        <circle cx={mapData.start.x} cy={mapData.start.y} r={5} fill="#4cc38a" stroke="#0f0f10" strokeWidth={1.5} />
        <circle cx={mapData.end.x} cy={mapData.end.y} r={5} fill="#ededed" stroke="#FF5A36" strokeWidth={2} />
      </svg>

      <div className="pointer-events-none absolute right-2 bottom-1.5 rounded bg-[#0f0f10]/75 px-1.5 py-0.5 text-[10px] text-[#85858b]">
        © Esri
      </div>
    </div>
  );
}

// ── Synchronized Elevation, HR & Pace Timeseries Charts ────────────────────

function formatPaceShort(secPerMi: number): string {
  if (!Number.isFinite(secPerMi) || secPerMi <= 0) return '—';
  let m = Math.floor(secPerMi / 60);
  let s = Math.round(secPerMi % 60);
  if (s === 60) {
    m += 1;
    s = 0;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function smoothAndSampleSeries(
  vals: Array<{ frac: number; v: number }>,
  maxPts = 72
): Array<{ frac: number; v: number }> {
  if (vals.length <= 2) return vals;
  const win = vals.length >= 20 ? 7 : vals.length >= 9 ? 5 : 3;
  const half = Math.floor(win / 2);

  // Rolling average preserving exact start and end points
  const smoothed = vals.map((pt, i) => {
    if (i === 0 || i === vals.length - 1) return pt;
    const lo = Math.max(0, i - half);
    const hi = Math.min(vals.length - 1, i + half);
    let sum = 0;
    let count = 0;
    for (let j = lo; j <= hi; j++) {
      sum += vals[j].v;
      count += 1;
    }
    return { frac: pt.frac, v: sum / count };
  });

  if (smoothed.length <= maxPts) return smoothed;
  const sampled: Array<{ frac: number; v: number }> = [];
  for (let i = 0; i < maxPts; i++) {
    const idx = Math.round((i / (maxPts - 1)) * (smoothed.length - 1));
    sampled.push(smoothed[idx]);
  }
  sampled[0] = smoothed[0];
  sampled[sampled.length - 1] = smoothed[smoothed.length - 1];
  return sampled;
}

function buildCatmullRomPath(
  pts: Array<{ x: number; y: number }>,
  minY: number,
  maxY: number
): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  const clampY = (y: number) => Math.max(minY, Math.min(maxY, y));
  const parts = [`M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = clampY(p1.y + (p2.y - p0.y) / 6);
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = clampY(p2.y - (p3.y - p1.y) / 6);
    parts.push(
      `C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
    );
  }
  return parts.join(' ');
}

export function ActivityTelemetryCharts({
  timeseries,
  distanceMi,
}: {
  timeseries: ActivityTimeseriesPoint[];
  distanceMi: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const gradPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [width, setWidth] = useState(540);
  const [hoverFrac, setHoverFrac] = useState<number | null>(null);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const update = (w: number) => {
      if (w > 0) setWidth(Math.max(240, Math.round(w)));
    };
    update(node.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      if (entries[0]) update(entries[0].contentRect.width);
    });
    ro.observe(node);
    return () => ro.disconnect();
  }, []);

  const hasElev = timeseries.filter((p) => p.altitude_ft !== null).length >= 2;
  const hasHr = timeseries.filter((p) => p.hr !== null).length >= 2;
  const hasPace = timeseries.filter((p) => p.pace_s_per_mi !== null && p.pace_s_per_mi < 1080).length >= 2;
  const cadenceSeries = timeseries
    .filter((p) => p.cadence != null && Number.isFinite(p.cadence) && p.cadence > 0)
    .map((p) => ({ frac: p.frac, v: p.cadence! < 120 ? p.cadence! * 2 : p.cadence! }));
  const powerSeries = timeseries
    .filter((p) => p.power_w != null && Number.isFinite(p.power_w) && p.power_w > 0)
    .map((p) => ({ frac: p.frac, v: p.power_w! }));
  const hasCadence = cadenceSeries.length >= 2;
  const hasPower = powerSeries.length >= 2;
  if (!hasElev && !hasHr && !hasPace && !hasCadence && !hasPower) return null;

  // Inner SVG width accounts for card horizontal padding (px-4 = 32px)
  const svgW = Math.max(200, width - 32);
  const padL = 42;
  const padR = 8;
  const padT = 10;
  const padB = 10;
  const h = 96;
  const plotW = Math.max(100, svgW - padL - padR);
  const plotH = h - padT - padB;

  const onMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rel = (e.clientX - rect.left - padL) / plotW;
    setHoverFrac(Math.max(0, Math.min(1, rel)));
  };

  const renderSeries = (
    id: string,
    label: string,
    unit: string,
    color: string,
    rawVals: Array<{ frac: number; v: number }>,
    opts: { invert?: boolean; fmt: (v: number) => string }
  ) => {
    if (rawVals.length < 2) return null;
    const vals = smoothAndSampleSeries(rawVals);
    const minV = Math.min(...vals.map((d) => d.v));
    const maxV = Math.max(...vals.map((d) => d.v));
    const avgV = vals.reduce((acc, d) => acc + d.v, 0) / vals.length;
    const span = Math.max(maxV - minV, 1);

    const toY = (v: number) => {
      const norm = (v - minV) / span;
      return opts.invert ? padT + norm * plotH : padT + plotH - norm * plotH;
    };

    const pts = vals.map((d) => ({
      x: padL + d.frac * plotW,
      y: toY(d.v),
      v: d.v,
      frac: d.frac,
    }));

    const avgY = toY(avgV);
    const line = buildCatmullRomPath(pts, padT, padT + plotH);
    const baseY = padT + plotH;
    const area = `${line} L ${pts[pts.length - 1].x.toFixed(1)} ${baseY.toFixed(1)} L ${pts[0].x.toFixed(1)} ${baseY.toFixed(1)} Z`;
    const gradId = `${gradPrefix}-${id}`;

    let hoverPt = null as (typeof pts)[0] | null;
    if (hoverFrac !== null) {
      hoverPt = pts.reduce((best, curr) =>
        Math.abs(curr.frac - hoverFrac) < Math.abs(best.frac - hoverFrac) ? curr : best
      );
    }

    const topLabel = opts.fmt(opts.invert ? minV : maxV);
    const botLabel = opts.fmt(opts.invert ? maxV : minV);
    const avgLabel = opts.fmt(avgV);
    const tooltipLeft = hoverPt ? Math.max(62, Math.min(svgW - 62, hoverPt.x)) : 0;

    return (
      <div
        key={id}
        className="rounded-xl border border-white/[0.06] bg-[#141415] px-4 py-3"
      >
        <div className="mb-1.5 flex items-center justify-between text-xs">
          <div className="flex items-center gap-2">
            <span
              className="inline-block h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: color }}
            />
            <span className="font-medium text-[#ededed]">{label}</span>
          </div>
          <span className="font-mono text-[11px] tabular-nums text-[#85858b]">
            Avg {avgLabel}{unit}
          </span>
        </div>

        <div className="relative">
          {hoverPt && (
            <div
              className="pointer-events-none absolute -top-1 z-10 -translate-x-1/2 rounded-md border border-white/[0.1] bg-[#0f0f10]/95 px-2 py-0.5 font-mono text-[10px] whitespace-nowrap tabular-nums text-[#ededed] shadow-sm"
              style={{ left: `${tooltipLeft}px` }}
            >
              <span style={{ color }}>{opts.fmt(hoverPt.v)}{unit}</span>
              <span className="mx-1 text-[#85858b]">·</span>
              <span className="text-[#a1a1a6]">{(hoverPt.frac * distanceMi).toFixed(2)} mi</span>
            </div>
          )}

          <svg
            width={svgW}
            height={h}
            viewBox={`0 0 ${svgW} ${h}`}
            className="block w-full touch-none select-none"
            onPointerMove={onMove}
            onPointerLeave={() => setHoverFrac(null)}
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity={0.24} />
                <stop offset="100%" stopColor={color} stopOpacity={0} />
              </linearGradient>
            </defs>

            {/* Subtle horizontal avg reference line (no boxy/vertical grid) */}
            <line
              x1={padL}
              y1={avgY}
              x2={svgW - padR}
              y2={avgY}
              stroke="rgba(237,237,237,0.08)"
              strokeDasharray="2 4"
            />

            {/* Min / avg / max reference labels */}
            <text
              x={padL - 8}
              y={padT + 4}
              textAnchor="end"
              fill="#85858b"
              fontSize={9}
              style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}
            >
              {topLabel}
            </text>
            {Math.abs(avgY - (padT + 4)) > 14 && Math.abs(baseY - avgY) > 14 && (
              <text
                x={padL - 8}
                y={avgY + 3}
                textAnchor="end"
                fill="#85858b"
                fillOpacity={0.7}
                fontSize={9}
                style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}
              >
                {avgLabel}
              </text>
            )}
            <text
              x={padL - 8}
              y={baseY + 2}
              textAnchor="end"
              fill="#85858b"
              fontSize={9}
              style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}
            >
              {botLabel}
            </text>

            {/* Soft gradient area fill + smooth cubic Bézier curve */}
            <path d={area} fill={`url(#${gradId})`} />
            <path
              d={line}
              fill="none"
              stroke={color}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />

            {hoverPt && (
              <>
                <line
                  x1={hoverPt.x}
                  y1={padT}
                  x2={hoverPt.x}
                  y2={baseY}
                  stroke="rgba(237,237,237,0.24)"
                  strokeWidth={1}
                />
                <circle cx={hoverPt.x} cy={hoverPt.y} r={6} fill={color} fillOpacity={0.2} />
                <circle cx={hoverPt.x} cy={hoverPt.y} r={3.5} fill={color} stroke="#141415" strokeWidth={1.5} />
              </>
            )}
          </svg>
        </div>
      </div>
    );
  };

  return (
    <div ref={containerRef} className="space-y-3">
      {hasElev &&
        renderSeries(
          'elev',
          'Elevation',
          ' ft',
          '#a1a1a6',
          timeseries.filter((p) => p.altitude_ft !== null).map((p) => ({ frac: p.frac, v: p.altitude_ft! })),
          { fmt: (v) => String(Math.round(v)) }
        )}
      {hasHr &&
        renderSeries(
          'hr',
          'Heart rate',
          ' bpm',
          '#FF5A36',
          timeseries.filter((p) => p.hr !== null).map((p) => ({ frac: p.frac, v: p.hr! })),
          { fmt: (v) => String(Math.round(v)) }
        )}
      {hasPace &&
        renderSeries(
          'pace',
          'Pace',
          '/mi',
          '#4cc38a',
          timeseries
            .filter((p) => p.pace_s_per_mi !== null && p.pace_s_per_mi < 1080)
            .map((p) => ({ frac: p.frac, v: p.pace_s_per_mi! })),
          { invert: true, fmt: formatPaceShort }
        )}
      {hasCadence &&
        renderSeries('cadence', 'Cadence', ' spm', '#7c93c3', cadenceSeries, {
          fmt: (v) => String(Math.round(v)),
        })}
      {hasPower &&
        renderSeries('power', 'Power', ' W', '#d99b38', powerSeries, {
          fmt: (v) => String(Math.round(v)),
        })}
    </div>
  );
}
