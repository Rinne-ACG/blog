import { useState } from 'react';
import type { TrendPoint } from './TrendChart';

export interface SPCResult {
  mean: number;
  sigma: number;
  ucl: number;   // 上控制限
  lcl: number;   // 下控制限
  reasons: string[][];          // 每个点触发的判异规则
  anomalyIndices: Set<number>;  // 异常点索引集合
}

/** 计算 SPC 统计量与判异结果 */
export function computeSPC(values: number[], sigmaLevel = 3): SPCResult {
  const n = values.length;
  if (n === 0) {
    return { mean: 0, sigma: 0, ucl: 0, lcl: 0, reasons: [], anomalyIndices: new Set() };
  }
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = n > 1
    ? values.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)
    : 0;
  const sigma = Math.sqrt(variance);
  const ucl = mean + sigmaLevel * sigma;
  const lcl = mean - sigmaLevel * sigma;

  const reasons: string[][] = Array.from({ length: n }, () => []);
  const add = (i: number, r: string) => {
    if (i >= 0 && i < n && !reasons[i].includes(r)) reasons[i].push(r);
  };

  // 规则1：点超出控制限
  values.forEach((v, i) => {
    if (v > ucl) add(i, '超出上控制限');
    if (v < lcl) add(i, '超出下控制限');
  });

  // 规则2：连续 9 点在中心线同侧
  let side = 0;
  let run = 0;
  for (let i = 0; i < n; i++) {
    const s = values[i] > mean ? 1 : values[i] < mean ? -1 : 0;
    if (s !== 0 && s === side) run++;
    else { side = s; run = 1; }
    if (run >= 9) {
      for (let j = i - run + 1; j <= i; j++) add(j, '连续9点同侧');
    }
  }

  // 规则3：连续 6 点上升或下降
  let dir = 0;
  let trend = 1;
  for (let i = 1; i < n; i++) {
    const d = values[i] > values[i - 1] ? 1 : values[i] < values[i - 1] ? -1 : 0;
    if (d !== 0 && d === dir) trend++;
    else { dir = d; trend = 1; }
    if (trend >= 6) {
      const label = d > 0 ? '连续6点上升' : '连续6点下降';
      for (let j = i - trend + 1; j <= i; j++) add(j, label);
    }
  }

  const anomalyIndices = new Set<number>();
  reasons.forEach((r, i) => { if (r.length > 0) anomalyIndices.add(i); });
  return { mean, sigma, ucl, lcl, reasons, anomalyIndices };
}

interface SPCChartProps {
  points: TrendPoint[];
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
const WARN_BG = '#fef2f2';
const ZONE_BG = '#ecfdf5';

/**
 * SPC 控制图（横向滚动）：
 * - 中心线 CL = 均值，上下控制限 = 均值 ± sigmaLevel×σ（样本标准差）
 * - 判异规则：越界 / 连续9点同侧 / 连续6点单调
 * - 异常点标红放大，悬停显示触发的判异原因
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
      <div className="flex items-center justify-center h-64 text-gray-400 text-sm">
        暂无数据
      </div>
    );
  }

  const values = points.map((p) => p.value);
  const spc = computeSPC(values, sigmaLevel);
  const { mean, sigma, ucl, lcl, reasons, anomalyIndices } = spc;

  const pad = { top: 46, right: 30, bottom: 82, left: 58 };
  const minWidth = 900;

  const dataMin = Math.min(...values, lcl);
  const dataMax = Math.max(...values, ucl);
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
  const tipW = 470;
  const tipX = hovered !== null
    ? Math.min(Math.max(xAt(hovered) - tipW / 2, pad.left), Math.max(pad.left, width - pad.right - tipW))
    : 0;

  const fmt = (v: number) => Number.isInteger(v) ? String(v) : v.toFixed(2);
  const sigmaTooSmall = sigma < 0.01;

  return (
    <div className="relative">
      <div className="overflow-x-auto rounded-lg" style={{ scrollbarWidth: 'thin' }}>
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          style={{ display: 'block' }}
          role="img"
          aria-label={`${valueLabel} SPC 控制图，可左右滑动查看`}
        >
          {/* 受控区底色（LCL 与 UCL 之间） */}
          <rect
            x={pad.left}
            y={yAt(ucl)}
            width={plotW}
            height={Math.max(0, yAt(lcl) - yAt(ucl))}
            fill={ZONE_BG}
            opacity={0.5}
          />
          {/* 越界警戒区：LCL 以下 / UCL 以上 */}
          <rect
            x={pad.left}
            y={yAt(lcl)}
            width={plotW}
            height={Math.max(0, pad.top + plotH - yAt(lcl))}
            fill={WARN_BG}
            opacity={0.75}
          />
          <rect
            x={pad.left}
            y={pad.top}
            width={plotW}
            height={Math.max(0, yAt(ucl) - pad.top)}
            fill={WARN_BG}
            opacity={0.75}
          />

          {/* 水平网格 */}
          {grids.map((g, i) => (
            <line key={`grid-${i}`} x1={pad.left} x2={pad.left + plotW} y1={yAt(g)} y2={yAt(g)} stroke="#e5e7eb" strokeWidth={1} />
          ))}

          {/* 控制限 UCL / LCL（红色虚线）与中心线 CL（蓝色实线） */}
          <line x1={pad.left} x2={pad.left + plotW} y1={yAt(ucl)} y2={yAt(ucl)} stroke={BAD} strokeWidth={1.5} strokeDasharray="6 4" opacity={0.85} />
          <line x1={pad.left} x2={pad.left + plotW} y1={yAt(lcl)} y2={yAt(lcl)} stroke={BAD} strokeWidth={1.5} strokeDasharray="6 4" opacity={0.85} />
          <line x1={pad.left} x2={pad.left + plotW} y1={yAt(mean)} y2={yAt(mean)} stroke={CL_COLOR} strokeWidth={2} opacity={0.9} />

          <text x={pad.left + 6} y={Math.max(pad.top + 12, yAt(ucl) - 5)} fontSize={11} fill={BAD} fontWeight={600}>
            UCL {fmt(ucl)}{unit}
          </text>
          <text x={pad.left + 6} y={yAt(mean) - 5} fontSize={11} fill={CL_COLOR} fontWeight={600}>
            CL {fmt(mean)}{unit}
          </text>
          <text x={pad.left + 6} y={Math.min(pad.top + plotH - 4, yAt(lcl) + 14)} fontSize={11} fill={BAD} fontWeight={600}>
            LCL {fmt(lcl)}{unit}
          </text>

          {/* 折线 */}
          {points.slice(0, -1).map((p, i) => (
            <line
              key={`seg-${i}`}
              x1={xAt(i)} y1={yAt(p.value)}
              x2={xAt(i + 1)} y2={yAt(points[i + 1].value)}
              stroke="#94a3b8"
              strokeWidth={2}
              strokeLinecap="round"
            />
          ))}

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
                {hoverPoint.seq ? ` · 序号 ${hoverPoint.seq}` : ''}
                {hoverPoint.date ? ` · ${hoverPoint.date}` : ''}
                {' · '}
                <tspan fill={anomalyIndices.has(hovered) ? '#fca5a5' : '#6ee7b7'} fontWeight={700}>
                  {valueLabel} {hoverPoint.value}{unit}
                </tspan>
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

      {/* 图例 + 提示 */}
      <div className="flex items-center justify-between flex-wrap gap-2 mt-2 text-[11px] text-gray-500">
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-1"><i className="inline-block w-2 h-2 rounded-full" style={{ background: GOOD }} />受控点</span>
          <span className="flex items-center gap-1"><i className="inline-block w-2 h-2 rounded-full" style={{ background: BAD }} />异常点</span>
          <span className="flex items-center gap-1"><i className="inline-block w-3 border-t-2 border-dashed" style={{ borderColor: BAD }} />控制限</span>
          <span className="flex items-center gap-1"><i className="inline-block w-3 border-t-2" style={{ borderColor: CL_COLOR }} />中心线</span>
        </div>
        {sigmaTooSmall ? (
          <span className="text-amber-600">数据波动极小（σ≈0），控制限参考意义有限</span>
        ) : (
          <span>判异：越界 · 连续9点同侧 · 连续6点单调</span>
        )}
      </div>
      {plotW > available && (
        <div className="text-center text-[11px] text-gray-400 mt-1 select-none">
          ← 左右滑动查看更多记录 →
        </div>
      )}
    </div>
  );
}
