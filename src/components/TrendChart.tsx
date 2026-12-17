import { useState } from 'react';

export interface TrendPoint {
  label: string;   // X 轴标签（如流转单号）
  value: number;   // Y 轴数值（如良品率）
  date?: string;   // 悬停提示：日期
  seq?: string;    // 悬停提示：序号
}

interface TrendChartProps {
  points: TrendPoint[];
  threshold?: number;      // 警戒阈值，默认 99
  unit?: string;           // 数值单位，默认 %
  yMin?: number;           // Y 轴下限（可选，默认按数据自适应）
  yMax?: number;           // Y 轴上限（可选）
  height?: number;         // 图高，默认 300
  pointGap?: number;       // 每个点的水平间距（px），默认 72
  goodColor?: string;      // 达标颜色
  badColor?: string;       // 低于阈值颜色
  valueLabel?: string;     // 悬停提示里的指标名
}

/**
 * 轻量 SVG 折线图（横向滚动）：
 * - 每个点固定水平间距，点数多时可左右滑动查看
 * - Y 轴刻度固定左侧，滑动时始终可读
 * - 逐段着色，任一端点低于阈值则该线段标红
 * - 阈值虚线 + 警戒区底色
 * - 鼠标悬停跟随显示该点详情
 */
export default function TrendChart({
  points,
  threshold = 99,
  unit = '%',
  yMin,
  yMax,
  height = 320,
  pointGap = 72,
  goodColor = '#10b981',
  badColor = '#ef4444',
  valueLabel = '良品率',
}: TrendChartProps) {
  const [hovered, setHovered] = useState<number | null>(null);

  const pad = { top: 40, right: 30, bottom: 78, left: 58 };
  const minWidth = 900;
  const n = points.length;

  if (n === 0) {
    return (
      <div className="flex items-center justify-center h-64 text-gray-400 text-sm">
        暂无数据
      </div>
    );
  }

  const values = points.map((p) => p.value);
  const dataMin = Math.min(...values, threshold);
  const dataMax = Math.max(...values, threshold);
  let minY = yMin ?? Math.floor(dataMin - 0.5);
  let maxY = yMax ?? Math.ceil(dataMax + 0.5);
  if (maxY - minY < 2) maxY = minY + 2; // 跨度太小时拉开，便于观察波动

  const span = maxY - minY || 1;
  const plotH = height - pad.top - pad.bottom;

  // 点少时铺开填满最小宽度；点多时固定间距并横向滚动
  const needed = (n - 1) * pointGap;
  const available = minWidth - pad.left - pad.right;
  const actualGap = n <= 1 ? 0 : Math.max(pointGap, available / (n - 1));
  const plotW = n <= 1 ? available : needed;
  const width = pad.left + plotW + pad.right;

  const xAt = (i: number) =>
    n === 1 ? pad.left + plotW / 2 : pad.left + i * actualGap;
  const yAt = (v: number) => pad.top + ((maxY - v) / span) * plotH;

  const gridCount = 4;
  const grids = Array.from({ length: gridCount + 1 }, (_, i) => minY + (i * span) / gridCount);
  const labelEvery = actualGap < 52 ? Math.max(1, Math.ceil(52 / actualGap)) : 1;

  const isBad = (v: number) => v < threshold;
  const hoverPoint = hovered !== null ? points[hovered] : null;

  const tipW = 430;
  const tipX = hovered !== null
    ? Math.min(Math.max(xAt(hovered) - tipW / 2, pad.left), width - pad.right - tipW)
    : 0;

  return (
    <div className="relative">
      {/* 可横向滚动的绘图区 */}
      <div className="overflow-x-auto rounded-lg" style={{ scrollbarWidth: 'thin' }}>
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          style={{ display: 'block' }}
          role="img"
          aria-label={`${valueLabel}趋势折线图，可左右滑动查看`}
        >
          {/* 警戒区底色（阈值线以下） */}
          <rect
            x={pad.left}
            y={yAt(threshold)}
            width={plotW}
            height={Math.max(0, pad.top + plotH - yAt(threshold))}
            fill="#fef2f2"
            opacity={0.7}
          />

          {/* Y 轴水平网格 */}
          {grids.map((g, i) => (
            <line
              key={`grid-${i}`}
              x1={pad.left}
              x2={pad.left + plotW}
              y1={yAt(g)}
              y2={yAt(g)}
              stroke="#e5e7eb"
              strokeWidth={1}
            />
          ))}

          {/* 阈值虚线 */}
          <line
            x1={pad.left}
            x2={pad.left + plotW}
            y1={yAt(threshold)}
            y2={yAt(threshold)}
            stroke={badColor}
            strokeWidth={1.5}
            strokeDasharray="6 4"
            opacity={0.85}
          />
          <text
            x={pad.left + plotW - 4}
            y={yAt(threshold) - 5}
            textAnchor="end"
            fontSize={11}
            fill={badColor}
            fontWeight={600}
          >
            警戒线 {threshold}{unit}
          </text>

          {/* 折线：逐段着色 */}
          {points.slice(0, -1).map((p, i) => {
            const next = points[i + 1];
            const bad = isBad(p.value) || isBad(next.value);
            return (
              <line
                key={`seg-${i}`}
                x1={xAt(i)}
                y1={yAt(p.value)}
                x2={xAt(i + 1)}
                y2={yAt(next.value)}
                stroke={bad ? badColor : goodColor}
                strokeWidth={2.2}
                strokeLinecap="round"
              />
            );
          })}

          {/* 数据点 + 悬停热区 */}
          {points.map((p, i) => {
            const bad = isBad(p.value);
            const active = hovered === i;
            return (
              <g key={`pt-${i}`}>
                <circle
                  cx={xAt(i)}
                  cy={yAt(p.value)}
                  r={active ? 6 : 4}
                  fill={bad ? badColor : goodColor}
                  stroke="#fff"
                  strokeWidth={active ? 2 : 1.2}
                />
                <circle
                  cx={xAt(i)}
                  cy={yAt(p.value)}
                  r={Math.min(actualGap / 2, 20)}
                  fill="transparent"
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={() => setHovered(i)}
                  onMouseLeave={() => setHovered(null)}
                />
              </g>
            );
          })}

          {/* X 轴标签（间隔抽稀，斜排避免重叠） */}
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

          {/* 悬停信息条（跟随该点，限制在图内） */}
          {hoverPoint && hovered !== null && (
            <g>
              <rect
                x={tipX}
                y={4}
                width={tipW}
                height={26}
                rx={6}
                fill="#1f2937"
                opacity={0.92}
              />
              <text
                x={tipX + tipW / 2}
                y={21}
                textAnchor="middle"
                fontSize={12}
                fill="#fff"
              >
                {hoverPoint.label}
                {hoverPoint.seq ? ` · 序号 ${hoverPoint.seq}` : ''}
                {hoverPoint.date ? ` · ${hoverPoint.date}` : ''}
                {' · '}
                <tspan fill={isBad(hoverPoint.value) ? '#fca5a5' : '#6ee7b7'} fontWeight={700}>
                  {valueLabel} {hoverPoint.value}{unit}
                </tspan>
              </text>
            </g>
          )}
        </svg>
      </div>

      {/* 固定左侧 Y 轴刻度（不随滚动移动） */}
      <div
        className="absolute left-0 top-0 pointer-events-none"
        style={{ width: pad.left, height }}
      >
        <div className="absolute inset-0" style={{ background: 'linear-gradient(to right, #fff 78%, rgba(255,255,255,0))' }} />
        {grids.map((g, i) => (
          <span
            key={`ylabel-${i}`}
            className="absolute right-2 text-[11px] text-gray-400"
            style={{ top: yAt(g) - 7 }}
          >
            {Number.isInteger(g) ? g : g.toFixed(1)}{unit}
          </span>
        ))}
      </div>

      {/* 滑动提示 */}
      {plotW > available && (
        <div className="text-center text-[11px] text-gray-400 mt-1 select-none">
          ← 左右滑动查看更多记录 →
        </div>
      )}
    </div>
  );
}
