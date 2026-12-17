import { useState } from 'react';
import type { TrendPoint } from './TrendChart';

export interface SPCPoint extends TrendPoint {
  n?: number;   // 样本量（实际此单总数 actualQty），p 图必需
}

export interface SPCResult {
  center: number;        // 中心线（良品率 %，按产量加权）
  pBar: number;          // 平均不良率（0~1）
  sigmaP: number;        // 平均不良率标准差
  pointUCL: number[];    // 每个点的上控制限（良品率 %）
  pointLCL: number[];    // 每个点的下控制限（良品率 %）
  avgUCL: number;        // 平均上控制限（概览用）
  avgLCL: number;        // 平均下控制限（概览用）
  reasons: string[][];   // 每个点触发的判异规则
  anomalyIndices: Set<number>;
}

/**
 * p 图计算（计件型比例数据的标准 SPC 控制图）
 * - 不良率 p_i = 1 - 良品率；平均不良率 p̄ 按产量加权
 * - 每个点控制限 = p̄ ± k·√(p̄(1-p̄)/n_i)，n_i 为该单实际产量
 * - 换算回良品率：UCL_yield = 1 - LCL_p（天然 ≤100%），LCL_yield = 1 - UCL_p
 */
export function computePChart(points: SPCPoint[], k = 3): SPCResult {
  const count = points.length;
  if (count === 0) {
    return {
      center: 0, pBar: 0, sigmaP: 0, pointUCL: [], pointLCL: [],
      avgUCL: 0, avgLCL: 0, reasons: [], anomalyIndices: new Set(),
    };
  }

  const ns = points.map((p) => (p.n && p.n > 0 ? p.n : 0));
  const totalN = ns.reduce((a, b) => a + b, 0);
  const totalDefect = points.reduce((s, p, i) => {
    if (ns[i] <= 0) return s;
    const defectRate = Math.max(0, Math.min(1, (100 - p.value) / 100));
    return s + ns[i] * defectRate;
  }, 0);
  const pBar = totalN > 0 ? totalDefect / totalN : 0;
  const center = (1 - pBar) * 100;

  const pointUCL: number[] = [];
  const pointLCL: number[] = [];
  let uclSum = 0;
  let lclSum = 0;
  points.forEach((_, i) => {
    const ni = ns[i] > 0 ? ns[i] : 1;
    const sigmaPi = Math.sqrt((pBar * (1 - pBar)) / ni);
    const uclP = Math.min(1, pBar + k * sigmaPi);
    const lclP = Math.max(0, pBar - k * sigmaPi);
    const uclY = (1 - lclP) * 100;
    const lclY = (1 - uclP) * 100;
    pointUCL.push(uclY);
    pointLCL.push(lclY);
    uclSum += uclY;
    lclSum += lclY;
  });
  const avgUCL = uclSum / count;
  const avgLCL = lclSum / count;
  const avgN = totalN / count;
  const sigmaP = avgN > 0 ? Math.sqrt((pBar * (1 - pBar)) / avgN) : 0;

  const reasons: string[][] = Array.from({ length: count }, () => []);
  const add = (i: number, r: string) => {
    if (i >= 0 && i < count && !reasons[i].includes(r)) reasons[i].push(r);
  };

  // 规则1：点超出该点自身的控制限
  points.forEach((p, i) => {
    if (p.value > pointUCL[i] + 1e-9) add(i, '超出上控制限');
    if (p.value < pointLCL[i] - 1e-9) add(i, '超出下控制限');
  });

  // 规则2：连续 9 点在中心线同侧
  let side = 0;
  let run = 0;
  for (let i = 0; i < count; i++) {
    const s = points[i].value > center ? 1 : points[i].value < center ? -1 : 0;
    if (s !== 0 && s === side) run++;
    else { side = s; run = 1; }
    if (run >= 9) for (let j = i - run + 1; j <= i; j++) add(j, '连续9点同侧');
  }

  // 规则3：连续 6 点单调
  let dir = 0;
  let trend = 1;
  for (let i = 1; i < count; i++) {
    const d = points[i].value > points[i - 1].value ? 1 : points[i].value < points[i - 1].value ? -1 : 0;
    if (d !== 0 && d === dir) trend++;
    else { dir = d; trend = 1; }
    if (trend >= 6) {
      const label = d > 0 ? '连续6点上升' : '连续6点下降';
      for (let j = i - trend + 1; j <= i; j++) add(j, label);
    }
  }

  const anomalyIndices = new Set<number>();
  reasons.forEach((r, i) => { if (r.length > 0) anomalyIndices.add(i); });
  return { center, pBar, sigmaP, pointUCL, pointLCL, avgUCL, avgLCL, reasons, anomalyIndices };
}

interface SPCChartProps {
  points: SPCPoint[];
  sigmaLevel?: number;     // 控制限倍数，默认 3
  unit?: string;
  yMin?: number;
  yMax?: number;
  height?: number;
  pointGap?: number;
  valueLabel?: string;
}

const GOOD = '#10b981';
const BAD = '#ef4444';
const CL_COLOR = '#2563eb';
const LIMIT_COLOR = '#0891b2';
const WARN_BG = '#fef2f2';
const ZONE_BG = '#ecfdf5';

/**
 * p 图控制图（横向滚动）：中心线=按产量加权的平均良品率；
 * 每个点的 UCL/LCL 随该单产量浮动，画成折线带；上限天然 ≤100%。
 */
export default function SPCChart({
  points,
  sigmaLevel = 3,
  unit = '%',
  yMin,
  yMax,
  height = 340,
  pointGap = 72,
  valueLabel = '良品率',
}: SPCChartProps) {
  const [hovered, setHovered] = useState<number | null>(null);

  const n = points.length;
  if (n === 0) {
    return (
      <div className="flex items-center justify-center h-64 text-gray-400 text-sm">暂无数据</div>
    );
  }

  const spc = computePChart(points, sigmaLevel);
  const { center, pointUCL, pointLCL, reasons, anomalyIndices, avgUCL, avgLCL, pBar } = spc;

  const pad = { top: 46, right: 30, bottom: 82, left: 58 };
  const minWidth = 900;

  const values = points.map((p) => p.value);
  const allLimits = [...pointUCL, ...pointLCL, ...values];
  const dataMin = Math.min(...allLimits);
  const dataMax = Math.min(100, Math.max(...allLimits));
  let minY = yMin ?? Math.floor((dataMin - 0.3) * 10) / 10;
  let maxY = yMax ?? Math.ceil((dataMax + 0.3) * 10) / 10;
  if (maxY - minY < 2) maxY = minY + 2;

  const span = maxY - minY || 1;
  const plotH = height - pad.top - pad.bottom;
  const needed = (n - 1) * pointGap;
  const available = minWidth - pad.left - pad.right;
  const actualGap = n <= 1 ? 0 : Math.max(pointGap, available / (n - 1));
  const plotW = n <= 1 ? available : needed;
  const width = pad.left + plotW + pad.right;

  const xAt = (i: number) => (n === 1 ? pad.left + plotW / 2 : pad.left + i * actualGap);
  const clampY = (v: number) => Math.max(minY, Math.min(maxY, v));
  const yAt = (v: number) => pad.top + ((maxY - clampY(v)) / span) * plotH;

  const gridCount = 4;
  const grids = Array.from({ length: gridCount + 1 }, (_, i) => minY + (i * span) / gridCount);
  const labelEvery = actualGap < 52 ? Math.max(1, Math.ceil(52 / actualGap)) : 1;

  const hoverPoint = hovered !== null ? points[hovered] : null;
  const tipW = 520;
  const tipX = hovered !== null
    ? Math.min(Math.max(xAt(hovered) - tipW / 2, pad.left), Math.max(pad.left, width - pad.right - tipW))
    : 0;

  const fmt = (v: number) => Number.isInteger(v) ? String(v) : v.toFixed(2);
  const sigmaTooSmall = pBar < 0.0001;

  const linePath = (getter: (i: number) => number) =>
    points.map((_, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yAt(getter(i)).toFixed(1)}`).join(' ');
  const reversePath = (getter: (i: number) => number) =>
    Array.from({ length: n }, (_, k) => {
      const i = n - 1 - k;
      return `L ${xAt(i).toFixed(1)} ${yAt(getter(i)).toFixed(1)}`;
    }).join(' ');

  const zonePath = `${linePath((i) => pointUCL[i])} ${reversePath((i) => pointLCL[i])} Z`;
  const upperWarnPath = `M ${xAt(0).toFixed(1)} ${pad.top} L ${xAt(n - 1).toFixed(1)} ${pad.top} ${reversePath((i) => pointUCL[i])} Z`;
  const lowerWarnPath = `M ${xAt(0).toFixed(1)} ${pad.top + plotH} L ${xAt(n - 1).toFixed(1)} ${pad.top + plotH} ${reversePath((i) => pointLCL[i])} Z`;

  return (
    <div className="relative">
      <div className="overflow-x-auto rounded-lg" style={{ scrollbarWidth: 'thin' }}>
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          style={{ display: 'block' }}
          role="img"
          aria-label={`${valueLabel} p 图控制图，可左右滑动查看`}
        >
          {/* 受控区（上下控制限之间）与越界区 */}
          <path d={zonePath} fill={ZONE_BG} opacity={0.55} />
          <path d={upperWarnPath} fill={WARN_BG} opacity={0.7} />
          <path d={lowerWarnPath} fill={WARN_BG} opacity={0.7} />

          {/* 水平网格 */}
          {grids.map((g, i) => (
            <line key={`grid-${i}`} x1={pad.left} x2={pad.left + plotW} y1={yAt(g)} y2={yAt(g)} stroke="#e5e7eb" strokeWidth={1} />
          ))}

          {/* 控制限折线（随产量浮动）与中心线 */}
          <path d={linePath((i) => pointUCL[i])} fill="none" stroke={LIMIT_COLOR} strokeWidth={1.5} strokeDasharray="6 4" />
          <path d={linePath((i) => pointLCL[i])} fill="none" stroke={LIMIT_COLOR} strokeWidth={1.5} strokeDasharray="6 4" />
          <line x1={pad.left} x2={pad.left + plotW} y1={yAt(center)} y2={yAt(center)} stroke={CL_COLOR} strokeWidth={2} />

          <text x={pad.left + 6} y={Math.max(pad.top + 12, yAt(avgUCL) - 5)} fontSize={11} fill={LIMIT_COLOR} fontWeight={600}>
            UCL ≈ {fmt(avgUCL)}{unit}
          </text>
          <text x={pad.left + 6} y={yAt(center) - 5} fontSize={11} fill={CL_COLOR} fontWeight={600}>
            CL {fmt(center)}{unit}
          </text>
          <text x={pad.left + 6} y={Math.min(pad.top + plotH - 4, yAt(avgLCL) + 14)} fontSize={11} fill={LIMIT_COLOR} fontWeight={600}>
            LCL ≈ {fmt(avgLCL)}{unit}
          </text>

          {/* 值折线 */}
          <path d={linePath((i) => values[i])} fill="none" stroke="#94a3b8" strokeWidth={2} strokeLinejoin="round" />

          {/* 数据点：异常点标红放大 */}
          {points.map((p, i) => {
            const isAnomaly = anomalyIndices.has(i);
            const active = hovered === i;
            return (
              <g key={`pt-${i}`}>
                {isAnomaly && (
                  <circle cx={xAt(i)} cy={yAt(p.value)} r={active ? 11 : 9} fill={BAD} opacity={0.18} />
                )}
                <circle
                  cx={xAt(i)} cy={yAt(p.value)} r={active ? 6 : 4}
                  fill={isAnomaly ? BAD : GOOD}
                  stroke="#fff" strokeWidth={active ? 2 : 1.2}
                />
                <circle
                  cx={xAt(i)} cy={yAt(p.value)} r={Math.min(actualGap / 2, 20)}
                  fill="transparent"
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={() => setHovered(i)}
                  onMouseLeave={() => setHovered(null)}
                />
              </g>
            );
          })}

          {/* X 轴标签 */}
          {points.map((p, i) =>
            i % labelEvery === 0 || i === n - 1 ? (
              <text
                key={`xlabel-${i}`}
                transform={`translate(${xAt(i)},${pad.top + plotH + 16}) rotate(-35)`}
                textAnchor="end"
                fontSize={10}
                fill="#9ca3af"
              >
                {p.label}
              </text>
            ) : null
          )}

          {/* 悬停信息条 */}
          {hoverPoint && hovered !== null && (
            <g>
              <rect x={tipX} y={4} width={tipW} height={28} rx={6} fill="#1f2937" opacity={0.94} />
              <text x={tipX + tipW / 2} y={23} textAnchor="middle" fontSize={12} fill="#fff">
                {hoverPoint.label}
                {hoverPoint.date ? ` · ${hoverPoint.date}` : ''}
                {' · '}
                <tspan fill={anomalyIndices.has(hovered) ? '#fca5a5' : '#6ee7b7'} fontWeight={700}>
                  {valueLabel} {hoverPoint.value}{unit}
                </tspan>
                {hoverPoint.n ? ` · 产量 ${hoverPoint.n}` : ''}
                {` · 限 ${fmt(pointLCL[hovered])}~${fmt(pointUCL[hovered])}${unit}`}
                {anomalyIndices.has(hovered) && reasons[hovered].length > 0 && (
                  <tspan fill="#fca5a5"> · {reasons[hovered].join('、')}</tspan>
                )}
              </text>
            </g>
          )}
        </svg>
      </div>

      {/* 固定左侧 Y 轴刻度 */}
      <div className="absolute left-0 top-0 pointer-events-none" style={{ width: pad.left, height }}>
        <div className="absolute inset-0" style={{ background: 'linear-gradient(to right, #fff 78%, rgba(255,255,255,0))' }} />
        {grids.map((g, i) => (
          <span key={`ylabel-${i}`} className="absolute right-2 text-[11px] text-gray-400" style={{ top: yAt(g) - 7 }}>
            {fmt(g)}{unit}
          </span>
        ))}
      </div>

      <div className="flex items-center justify-between flex-wrap gap-2 mt-2 text-[11px] text-gray-500">
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-1"><i className="inline-block w-2 h-2 rounded-full" style={{ background: GOOD }} />受控点</span>
          <span className="flex items-center gap-1"><i className="inline-block w-2 h-2 rounded-full" style={{ background: BAD }} />异常点</span>
          <span className="flex items-center gap-1"><i className="inline-block w-3 border-t-2 border-dashed" style={{ borderColor: LIMIT_COLOR }} />控制限(随产量)</span>
          <span className="flex items-center gap-1"><i className="inline-block w-3 border-t-2" style={{ borderColor: CL_COLOR }} />中心线</span>
        </div>
        {sigmaTooSmall ? (
          <span className="text-amber-600">不良率≈0，控制限参考意义有限</span>
        ) : (
          <span>判异：越界 · 连续9点同侧 · 连续6点单调</span>
        )}
      </div>
      {plotW > available && (
        <div className="text-center text-[11px] text-gray-400 mt-1 select-none">← 左右滑动查看更多记录 →</div>
      )}
    </div>
  );
}
