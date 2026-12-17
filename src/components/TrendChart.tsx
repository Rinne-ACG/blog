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
  goodColor?: string;      // 达标颜色
  badColor?: string;       // 低于阈值颜色
  valueLabel?: string;     // 悬停提示里的指标名
}

/**
 * 轻量 SVG 折线图：
 * - 逐段着色，任一端点低于阈值则该线段标红
 * - 阈值虚线 + 警戒区底色
 * - 鼠标悬停显示该点详情
 * - 自适应宽度（viewBox 缩放）
 */
export default function TrendChart({
  points,
  threshold = 99,
  unit = '%',
  yMin,
  yMax,
  height = 300,
  goodColor = '#10b981',
  badColor = '#ef4444',
  valueLabel = '良品率',
}: TrendChartProps) {
  const [hovered, setHovered] = useState<number | null>(null);

  const width = 1000;
  const pad = { top: 40, right: 26, bottom: 74, left: 58 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  if (points.length === 0) {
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
  const xAt = (i: number) =>
    points.length === 1 ? pad.left + plotW / 2 : pad.left + (i * plotW) / (points.length - 1);
  const yAt = (v: number) => pad.top + ((maxY - v) / span) * plotH;

  const gridCount = 4;
  const grids = Array.from({ length: gridCount + 1 }, (_, i) => minY + (i * span) / gridCount);
  const labelEvery = Math.max(1, Math.ceil(points.length / 14));

  const isBad = (v: number) => v < threshold;

  const hoverPoint = hovered !== null ? points[hovered] : null;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      style={{ height: 'auto', display: 'block' }}
      role="img"
      aria-label={`${valueLabel}趋势折线图`}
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

      {/* Y 轴网格与刻度 */}
      {grids.map((g, i) => (
        <g key={`grid-${i}`}>
          <line
            x1={pad.left}
            x2={pad.left + plotW}
            y1={yAt(g)}
            y2={yAt(g)}
            stroke="#e5e7eb"
            strokeWidth={1}
          />
          <text
            x={pad.left - 8}
            y={yAt(g) + 4}
            textAnchor="end"
            fontSize={11}
            fill="#9ca3af"
          >
            {Number.isInteger(g) ? g : g.toFixed(1)}{unit}
          </text>
        </g>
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
              r={active ? 6 : 3.6}
              fill={bad ? badColor : goodColor}
              stroke="#fff"
              strokeWidth={active ? 2 : 1.2}
            />
            <circle
              cx={xAt(i)}
              cy={yAt(p.value)}
              r={13}
              fill="transparent"
              style={{ cursor: 'pointer' }}
              onMouseEnter={() => setHovered(i)}
              onMouseLeave={() => setHovered(null)}
            />
          </g>
        );
      })}

      {/* X 轴标签（间隔显示，避免重叠） */}
      {points.map((p, i) =>
        i % labelEvery === 0 || i === points.length - 1 ? (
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

      {/* 悬停信息条（顶部居中） */}
      {hoverPoint && hovered !== null && (
        <g>
          <rect
            x={width / 2 - 250}
            y={4}
            width={500}
            height={26}
            rx={6}
            fill="#1f2937"
            opacity={0.92}
          />
          <text
            x={width / 2}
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
  );
}
