import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import type { EChartsOption } from 'echarts';

interface EChartProps {
  option: EChartsOption;
  height?: number | string;
  className?: string;
  onItemClick?: (params: { name?: string; data?: unknown; seriesName?: string }) => void;
}

export function EChart({ option, height = 280, className = '', onItemClick }: EChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = echarts.init(el, undefined, { renderer: 'canvas' });
    chartRef.current = chart;

    const ro = new ResizeObserver(() => {
      chart.resize();
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setOption(
      {
        backgroundColor: 'transparent',
        textStyle: {
          fontFamily: "'Inter', system-ui, sans-serif",
          color: '#a1a1aa'
        },
        tooltip: {
          backgroundColor: '#090a0d',
          borderColor: '#27272a',
          borderWidth: 1,
          textStyle: { color: '#f4f4f5', fontSize: 12 }
        },
        ...option
      },
      { notMerge: true }
    );
  }, [option]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !onItemClick) return;
    const handler = (params: unknown) => {
      onItemClick(params as { name?: string; data?: unknown; seriesName?: string });
    };
    chart.on('click', handler);
    return () => {
      chart.off('click', handler);
    };
  }, [onItemClick]);

  return (
    <div
      ref={containerRef}
      style={{ height: typeof height === 'number' ? `${height}px` : height, width: '100%' }}
      className={className}
    />
  );
}
