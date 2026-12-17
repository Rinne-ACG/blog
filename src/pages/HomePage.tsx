import { useState, useEffect, useMemo, useCallback } from 'react';
import { supabase, getIsolatedUser } from '../lib/supabase';
import type { ProductionRecord } from '../types';
import TrendChart, { type TrendPoint } from '../components/TrendChart';

type DashRecord = ProductionRecord & { sheetName?: string };

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const fmt = (n: number) => round2(n).toFixed(2);

/* 解析作业员字段：去掉工序前缀，按分隔符拆成姓名数组
   "钉卷：蒋巧林"        → ["蒋巧林"]
   "钉卷：刘立波、蒋巧林" → ["刘立波", "蒋巧林"] */
const parseOperators = (raw: string): string[] => {
  let text = (raw || '').trim();
  if (!text) return [];
  // 取最后一个冒号后的内容（兼容中/英文冒号），避开工序名里的冒号
  const colonIdx = Math.max(text.lastIndexOf('：'), text.lastIndexOf(':'));
  if (colonIdx >= 0) text = text.slice(colonIdx + 1);
  // 按常见分隔符拆分：顿号、逗号、斜杠、竖线、空白
  return text.split(/[、,，/|｜\s]+/).map(s => s.trim()).filter(Boolean);
};

const DEFECT_FIELDS: { key: keyof ProductionRecord; label: string }[] = [
  { key: 'defectShort', label: '短路' },
  { key: 'defectBurst', label: '爆破' },
  { key: 'defectBottomConvex', label: '底凸' },
  { key: 'defectVoltage', label: '耐压' },
  { key: 'defectAppearance', label: '外观' },
  { key: 'defectLeakage', label: '漏电' },
  { key: 'defectHighCap', label: '高容' },
  { key: 'defectLowCap', label: '低容' },
  { key: 'defectDF', label: 'DF' },
];

/* 红黄绿灯配色 */
const gauge = (v: number, good: number, warn: number) =>
  v >= good ? 'emerald' : v >= warn ? 'amber' : 'red';
const gaugeText: Record<string, string> = {
  emerald: 'text-emerald-600', amber: 'text-amber-500', red: 'text-red-500',
};
const gaugeBg: Record<string, string> = {
  emerald: 'bg-emerald-50 border-emerald-100',
  amber: 'bg-amber-50 border-amber-100',
  red: 'bg-red-50 border-red-100',
};
const barColor: Record<string, string> = {
  emerald: 'bg-emerald-500', amber: 'bg-amber-400', red: 'bg-red-500', indigo: 'bg-indigo-500',
};

/* ─── 模块级缓存：同一会话内切换页面回来秒开 ─── */
let memCache: { key: string; records: DashRecord[] } | null = null;
let lastFetchKey = '';
let lastFetchTs = 0;
const CACHE_TTL = 60_000; // 60 秒内不重复联网

function MiniBar({ label, value, max, display, color }: {
  label: string; value: number; max: number; display: string; color: string;
}) {
  const pct = max > 0 ? Math.max(0, Math.min(100, value / max * 100)) : 0;
  return (
    <div className="mb-2.5">
      <div className="flex justify-between text-xs mb-1">
        <span className="text-gray-600">{label}</span>
        <span className="font-medium text-gray-700">{display}</span>
      </div>
      <div className="w-full bg-gray-100 rounded-full h-2.5 overflow-hidden">
        <div className={`h-2.5 rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export default function HomePage() {
  const [records, setRecords] = useState<DashRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [selectedSheet, setSelectedSheet] = useState('__all__');

  const load = useCallback(async (force = false) => {
    const isoUser = await getIsolatedUser();
    const cacheKey = `dash_${isoUser.isIsolated && isoUser.userId ? isoUser.userId : 'shared'}`;

    // 1. 先显示缓存（内存优先，其次 localStorage），避免白屏等待
    if (!force) {
      let cached: DashRecord[] | null = memCache?.key === cacheKey ? memCache.records : null;
      if (!cached) {
        try {
          const raw = localStorage.getItem(cacheKey);
          if (raw) cached = JSON.parse(raw) as DashRecord[];
        } catch { /* 忽略损坏缓存 */ }
      }
      if (cached && cached.length > 0) {
        setRecords(cached);
        setLoading(false);
        memCache = { key: cacheKey, records: cached };
        // 缓存新鲜则直接返回，不再联网
        if (lastFetchKey === cacheKey && Date.now() - lastFetchTs < CACHE_TTL) return;
      }
    }

    // 2. 后台联网刷新
    setRefreshing(true);
    setError('');
    try {
      let sheetsQuery = supabase.from('sheets').select('id, name');
      if (isoUser.isIsolated && isoUser.userId) {
        sheetsQuery = sheetsQuery.eq('user_id', isoUser.userId);
      } else if (!isoUser.isIsolated) {
        sheetsQuery = sheetsQuery.is('user_id', null);
      }
      const { data: sheetsData, error: se } = await sheetsQuery;
      if (se) throw se;
      if (!sheetsData || sheetsData.length === 0) {
        setRecords([]);
        memCache = { key: cacheKey, records: [] };
        return;
      }
      const sheetIds = sheetsData.map(s => s.id);
      const nameMap: Record<string, string> = {};
      sheetsData.forEach(s => { nameMap[s.id] = s.name; });

      // 2a. 先拿总数
      const { count, error: ce } = await supabase
        .from('records')
        .select('id', { count: 'exact', head: true })
        .in('sheet_id', sheetIds);
      if (ce) throw ce;

      // 2b. 并行分页拉取（3 页同时请求，而非串行等待）
      const pageSize = 1000;
      const pageCount = Math.ceil((count ?? 0) / pageSize);
      let all: any[] = [];
      if (pageCount > 0) {
        const pages = await Promise.all(
          Array.from({ length: pageCount }, (_, i) =>
            supabase
              .from('records')
              .select('*')
              .in('sheet_id', sheetIds)
              .order('created_at', { ascending: false })
              .range(i * pageSize, i * pageSize + pageSize - 1)
          )
        );
        for (const p of pages) {
          if (p.error) throw p.error;
          if (p.data?.length) all = all.concat(p.data);
        }
      }

      const mapped: DashRecord[] = all.map(r => ({
        id: r.id,
        entryDate: r.entry_date ?? '',
        seq: r.seq ?? '',
        materialCode: r.material_code ?? '',
        spec: r.spec ?? '',
        size: r.size ?? '',
        workOrderNo: r.work_order_no ?? '',
        positiveFoilVoltage: r.positive_foil_voltage ?? '',
        designQty: r.design_qty ?? 0,
        actualQty: r.actual_qty ?? 0,
        windingQty: r.winding_qty ?? 0,
        goodQty: r.good_qty ?? 0,
        loss: r.loss ?? 0,
        firstBottomConvexShortBurstRate: r.first_bottom_convex_short_burst_rate ?? 0,
        firstPassRate: r.first_pass_rate ?? 0,
        batchYieldRate: r.batch_yield_rate ?? 0,
        defectShort: r.defect_short ?? 0,
        defectBurst: r.defect_burst ?? 0,
        defectBottomConvex: r.defect_bottom_convex ?? 0,
        defectVoltage: r.defect_voltage ?? 0,
        defectAppearance: r.defect_appearance ?? 0,
        defectLeakage: r.defect_leakage ?? 0,
        defectHighCap: r.defect_high_cap ?? 0,
        defectLowCap: r.defect_low_cap ?? 0,
        defectDF: r.defect_df ?? 0,
        operator: r.operator ?? '',
        notes: r.notes ?? '',
        reworkOrderNo: r.rework_order_no ?? '',
        comments: r.comments ?? undefined,
        user_id: r.user_id ?? undefined,
        sheetName: nameMap[r.sheet_id] || '',
      }));
      setRecords(mapped);
      memCache = { key: cacheKey, records: mapped };
      lastFetchKey = cacheKey;
      lastFetchTs = Date.now();
      // localStorage 只存驾驶舱用得到的精简字段，减小体积
      try {
        const slim = mapped.map(({ id, sheetName, spec, workOrderNo, seq, entryDate,
          designQty, actualQty, windingQty, goodQty, firstPassRate, reworkOrderNo, batchYieldRate,
          defectShort, defectBurst, defectBottomConvex, defectVoltage, defectAppearance,
          defectLeakage, defectHighCap, defectLowCap, defectDF, operator }) => ({
          id, sheetName, spec, workOrderNo, seq, entryDate, designQty, actualQty, windingQty,
          goodQty, firstPassRate, reworkOrderNo, batchYieldRate, defectShort, defectBurst,
          defectBottomConvex, defectVoltage, defectAppearance, defectLeakage, defectHighCap,
          defectLowCap, defectDF, operator,
        }));
        localStorage.setItem(cacheKey, JSON.stringify(slim));
      } catch { /* 超量忽略 */ }
    } catch (e: any) {
      setError(e?.message ?? '数据加载失败');
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  /* 可选月份列表（按工作表名去重排序） */
  const sheetNames = useMemo(() => {
    const set = new Set<string>();
    records.forEach(r => { if (r.sheetName) set.add(r.sheetName); });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [records]);

  /* 当前查看范围的数据（全部 or 某月），所有统计基于此派生 */
  const scoped = useMemo(
    () => selectedSheet === '__all__' ? records : records.filter(r => r.sheetName === selectedSheet),
    [records, selectedSheet]
  );
  const scopeLabel = selectedSheet === '__all__' ? '全部工作表合计' : selectedSheet;

  const s = useMemo(() => {
    const rs = scoped;
    const n = rs.length;
    const totalDesign = rs.reduce((a, r) => a + r.designQty, 0);
    const totalActual = rs.reduce((a, r) => a + r.actualQty, 0);
    const totalGood = rs.reduce((a, r) => a + r.goodQty, 0);
    const totalWinding = rs.reduce((a, r) => a + r.windingQty, 0);
    const passRate = totalActual > 0 ? round2(totalGood / totalActual * 100) : 0;
    const avgLoss = totalDesign > 0 ? round2((totalActual - totalDesign) / totalDesign * 100) : 0;
    const bsb = totalWinding > 0
      ? round2(rs.reduce((a, r) => a + r.defectShort + r.defectBurst + r.defectBottomConvex, 0) / totalWinding * 100)
      : 0;
    const below98 = rs.filter(r => r.firstPassRate < 98).length;
    const reworkCount = rs.filter(r => (r.reworkOrderNo || '').trim()).length;
    const byRec = rs.filter(r => (r.batchYieldRate || 0) > 0);
    const batchYieldAvg = byRec.length
      ? round2(byRec.reduce((a, r) => a + (r.batchYieldRate || 0), 0) / byRec.length) : 0;

    const defects = DEFECT_FIELDS
      .map(f => ({ label: f.label, count: rs.reduce((a, r) => a + (Number(r[f.key]) || 0), 0) }))
      .sort((a, b) => b.count - a.count);
    const defectTotal = defects.reduce((a, d) => a + d.count, 0);
    let cum = 0;
    const defectsCum = defects.map(d => {
      cum += d.count;
      return {
        ...d,
        pct: defectTotal > 0 ? round2(d.count / defectTotal * 100) : 0,
        cum: defectTotal > 0 ? round2(cum / defectTotal * 100) : 0,
      };
    });

    const opMap: Record<string, { good: number; actual: number; count: number }> = {};
    rs.forEach(r => {
      const names = parseOperators(r.operator);
      const list = names.length > 0 ? names : ['未填写'];
      // 多人合作：这一单的产量、良品数由各人均分
      const share = 1 / list.length;
      list.forEach(name => {
        if (!opMap[name]) opMap[name] = { good: 0, actual: 0, count: 0 };
        opMap[name].good += r.goodQty * share;
        opMap[name].actual += r.actualQty * share;
        opMap[name].count += 1;
      });
    });
    const operators = Object.entries(opMap)
      .map(([name, o]) => ({
        name,
        count: o.count,
        actual: round2(o.actual),
        good: round2(o.good),
        rate: o.actual > 0 ? round2(o.good / o.actual * 100) : 0,
      }))
      .sort((a, b) => b.actual - a.actual);

    const parseV = (v: string) => { const num = parseFloat(v); return isNaN(num) ? null : num; };
    const layers = [
      { label: '低压 ≤120V', test: (v: number | null) => v !== null && v <= 120 },
      { label: '中压 160-400V', test: (v: number | null) => v !== null && v >= 160 && v < 400 },
      { label: '高压 ≥400V', test: (v: number | null) => v !== null && v >= 400 },
    ].map(l => {
      const list = rs.filter(r => l.test(parseV(r.spec)));
      const a = list.reduce((acc, r) => acc + r.actualQty, 0);
      const g = list.reduce((acc, r) => acc + r.goodQty, 0);
      return { label: l.label, count: list.length, rate: a > 0 ? round2(g / a * 100) : 0 };
    });

    const passTrend: TrendPoint[] = rs.slice().reverse().map(r => ({
      label: r.workOrderNo || r.seq || '—',
      value: r.firstPassRate,
      date: r.entryDate,
      seq: r.sheetName,
    }));

    const monthMap: Record<string, { good: number; actual: number; count: number }> = {};
    rs.forEach(r => {
      const name = r.sheetName || '未知工作表';
      if (!monthMap[name]) monthMap[name] = { good: 0, actual: 0, count: 0 };
      monthMap[name].good += r.goodQty;
      monthMap[name].actual += r.actualQty;
      monthMap[name].count += 1;
    });
    const monthTrend: TrendPoint[] = Object.entries(monthMap).map(([name, o]) => ({
      label: name,
      value: o.actual > 0 ? round2(o.good / o.actual * 100) : 0,
      seq: `${o.count} 条记录`,
    }));

    return {
      n, totalActual, totalGood, passRate, avgLoss, bsb, below98, reworkCount, batchYieldAvg,
      defectsCum, defectTotal, operators, layers, passTrend, monthTrend,
    };
  }, [scoped]);

  return (
    <div className="max-w-6xl mx-auto px-4 py-8 space-y-6">
      {/* 标题栏 */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-gray-900">🏭 质量驾驶舱</h1>
          <p className="text-sm text-gray-500 mt-1">核心 KPI / 关键趋势 / 绩效一屏监控</p>
        </div>
        <button
          onClick={() => load(true)}
          disabled={loading || refreshing}
          className="px-4 py-2 text-sm font-medium bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50"
        >
          {loading || refreshing ? '更新中…' : '↻ 刷新数据'}
        </button>
      </div>

      {/* 查看范围切换 */}
      {!loading && sheetNames.length > 0 && (
        <div className="flex items-center gap-3 flex-wrap bg-white border border-gray-200 rounded-xl px-4 py-3">
          <span className="text-sm text-gray-600">查看范围</span>
          <select
            value={selectedSheet}
            onChange={e => setSelectedSheet(e.target.value)}
            className="px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white"
          >
            <option value="__all__">全部工作表（总和）</option>
            {sheetNames.map(name => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
          <span className="text-xs text-gray-400">
            当前 {s.n.toLocaleString()} 条记录 · {refreshing ? '后台更新中…' : '数据已同步'}
          </span>
        </div>
      )}

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-600 text-sm rounded-lg px-4 py-3">
          数据加载失败：{error}（当前显示的是缓存数据）
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center h-64 text-gray-400 text-sm">正在加载数据…</div>
      ) : s.n === 0 && sheetNames.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-64 text-gray-400 text-sm gap-2">
          <svg className="w-12 h-12 opacity-40" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
          </svg>
          <p>暂无数据，请先在「生产统计」导入 Excel 或录入记录</p>
        </div>
      ) : s.n === 0 ? (
        <div className="flex items-center justify-center h-64 text-gray-400 text-sm">「{scopeLabel}」暂无数据</div>
      ) : (
        <>
          {/* KPI 卡片 */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
            <div className="bg-white border border-gray-200 rounded-xl p-4">
              <div className="text-xs text-gray-500 mb-2">记录单数</div>
              <div className="text-2xl font-extrabold text-gray-800">{s.n.toLocaleString()}</div>
              <div className="text-xs text-gray-400 mt-1 truncate" title={scopeLabel}>{scopeLabel}</div>
            </div>
            <div className="bg-white border border-gray-200 rounded-xl p-4">
              <div className="text-xs text-gray-500 mb-2">总产量</div>
              <div className="text-2xl font-extrabold text-indigo-600">{s.totalActual.toLocaleString()}</div>
              <div className="text-xs text-gray-400 mt-1">实际此单总数</div>
            </div>
            <div className={`border rounded-xl p-4 ${gaugeBg[gauge(s.passRate, 99, 98)]}`}>
              <div className="text-xs text-gray-500 mb-2">综合良品率</div>
              <div className={`text-2xl font-extrabold ${gaugeText[gauge(s.passRate, 99, 98)]}`}>{fmt(s.passRate)}%</div>
              <div className="text-xs text-gray-400 mt-1">≥99 绿 / 98-99 黄 / &lt;98 红</div>
            </div>
            <div className={`border rounded-xl p-4 ${gaugeBg[gauge(2 - s.bsb, 1, 0)]}`}>
              <div className="text-xs text-gray-500 mb-2">一次底凸短路爆破率</div>
              <div className={`text-2xl font-extrabold ${gaugeText[gauge(2 - s.bsb, 1, 0)]}`}>{fmt(s.bsb)}%</div>
              <div className="text-xs text-gray-400 mt-1">≤1 绿 / 1-2 黄 / &gt;2 红</div>
            </div>
            <div className={`border rounded-xl p-4 ${gaugeBg[gauge(2 - s.avgLoss, 1, 0)]}`}>
              <div className="text-xs text-gray-500 mb-2">平均损耗率</div>
              <div className={`text-2xl font-extrabold ${gaugeText[gauge(2 - s.avgLoss, 1, 0)]}`}>{fmt(s.avgLoss)}%</div>
              <div className="text-xs text-gray-400 mt-1">≤1 绿 / 1-2 黄 / &gt;2 红</div>
            </div>
            <div className={`border rounded-xl p-4 ${s.below98 > 0 ? gaugeBg.red : gaugeBg.emerald}`}>
              <div className="text-xs text-gray-500 mb-2">低于 98% 记录</div>
              <div className={`text-2xl font-extrabold ${s.below98 > 0 ? gaugeText.red : gaugeText.emerald}`}>{s.below98}</div>
              <div className="text-xs text-gray-400 mt-1">重工单 {s.reworkCount} 条</div>
            </div>
          </div>

          {/* 关键指标趋势 */}
          <div className="bg-white border border-gray-200 rounded-xl p-5">
            <div className="flex items-baseline justify-between flex-wrap gap-2 mb-2">
              <h3 className="text-base font-bold text-gray-900">📈 老化、测试良品率趋势</h3>
              <span className="text-xs text-gray-400">{scopeLabel} · 低于 98% 自动标红</span>
            </div>
            <div className="flex items-center gap-5 text-xs mb-2">
              <span className="text-gray-500">平均 <b className="text-gray-800">{fmt(s.passTrend.reduce((a, p) => a + p.value, 0) / (s.passTrend.length || 1))}%</b></span>
              <span className="text-gray-500">最低 <b className="text-red-500">{s.passTrend.length ? fmt(Math.min(...s.passTrend.map(p => p.value))) : 0}%</b></span>
              <span className="text-gray-500">低于98% <b className="text-red-500">{s.below98} 条</b></span>
            </div>
            <TrendChart points={s.passTrend} threshold={98} unit="%" yMax={100} height={280} valueLabel="老化测试良品率" />
          </div>

          {/* 帕累托 + 作业员绩效 */}
          <div className="grid lg:grid-cols-2 gap-6">
            <div className="bg-white border border-gray-200 rounded-xl p-5">
              <div className="flex items-baseline justify-between mb-4">
                <h3 className="text-base font-bold text-gray-900">🔧 九项不良帕累托</h3>
                <span className="text-xs text-gray-400">合计 {s.defectTotal.toLocaleString()} 件</span>
              </div>
              {s.defectTotal > 0 ? (
                <>
                  {s.defectsCum.map((d, i) => (
                    <div key={d.label} className="mb-2">
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-gray-600">{i + 1}. {d.label}</span>
                        <span className="text-gray-500">{d.count.toLocaleString()} 件 · {fmt(d.pct)}% · 累计 {fmt(d.cum)}%</span>
                      </div>
                      <div className="w-full bg-gray-100 rounded-full h-2.5 overflow-hidden">
                        <div className={`h-2.5 rounded-full ${i < 3 ? 'bg-red-500' : 'bg-indigo-400'}`}
                          style={{ width: `${s.defectsCum[0].count > 0 ? d.count / s.defectsCum[0].count * 100 : 0}%` }} />
                      </div>
                    </div>
                  ))}
                  <p className="text-xs text-gray-400 mt-3">红色为前三大不良，优先改善这些项目。</p>
                </>
              ) : (
                <div className="h-40 flex items-center justify-center text-gray-400 text-sm">暂无不良数据</div>
              )}
            </div>

            <div className="bg-white border border-gray-200 rounded-xl p-5">
              <div className="flex items-baseline justify-between mb-4">
                <h3 className="text-base font-bold text-gray-900">👷 作业员绩效对比</h3>
                <span className="text-xs text-gray-400">按产量排序 · 多人合作均分</span>
              </div>
              {s.operators.length > 0 ? (
                <div className="max-h-80 overflow-auto">
                  {s.operators.slice(0, 15).map((o, i) => {
                    const maxActual = s.operators[0].actual || 1;
                    const gc = o.actual > 0 ? gauge(o.rate, 99, 98) : 'indigo';
                    return (
                      <div key={o.name} className="mb-2.5">
                        <div className="flex items-center justify-between text-xs mb-1 gap-2">
                          <span className="text-gray-700 font-medium truncate">
                            {i + 1}. {o.name}
                            <span className="text-gray-400 font-normal">（{o.count} 单）</span>
                          </span>
                          <span className="flex items-center gap-2 shrink-0">
                            <span className="text-gray-600">产量 <b className="text-indigo-600">{Math.round(o.actual).toLocaleString()}</b></span>
                            <span className={`font-semibold ${gaugeText[gc]}`}>{o.actual > 0 ? fmt(o.rate) + '%' : '—'}</span>
                          </span>
                        </div>
                        <div className="w-full bg-gray-100 rounded-full h-2.5 overflow-hidden">
                          <div className={`h-2.5 rounded-full ${barColor[gc]}`}
                            style={{ width: `${Math.max(0, Math.min(100, o.actual / maxActual * 100))}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="h-40 flex items-center justify-center text-gray-400 text-sm">暂无作业员数据</div>
              )}
              <p className="text-xs text-gray-400 mt-3">
                多人合作（如"刘立波、蒋巧林"）时该单产量与良品数由各人均分 · 良品率颜色：绿 ≥99% / 黄 98-99% / 红 &lt;98%
              </p>
            </div>
          </div>

          {/* 跨月趋势 + 电压分层 */}
          <div className="grid lg:grid-cols-2 gap-6">
            <div className="bg-white border border-gray-200 rounded-xl p-5">
              <h3 className="text-base font-bold text-gray-900 mb-3">📅 跨工作表良品率趋势</h3>
              <TrendChart points={s.monthTrend} threshold={98} unit="%" yMax={100} height={240} pointGap={110} valueLabel="良品率" />
            </div>
            <div className="bg-white border border-gray-200 rounded-xl p-5">
              <h3 className="text-base font-bold text-gray-900 mb-4">⚡ 电压分层良品率</h3>
              {s.layers.map(l => (
                <MiniBar
                  key={l.label}
                  label={`${l.label}（${l.count} 条）`}
                  value={l.rate}
                  max={100}
                  display={l.count > 0 ? `${fmt(l.rate)}%` : '无数据'}
                  color={l.count > 0 ? barColor[gauge(l.rate, 99, 98)] : 'bg-gray-300'}
                />
              ))}
              <p className="text-xs text-gray-400 mt-4">按规格电压划分：低压 ≤120V · 中压 160-400V · 高压 ≥400V</p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
