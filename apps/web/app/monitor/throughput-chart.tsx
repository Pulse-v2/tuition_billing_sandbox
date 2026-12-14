"use client";

import { useState } from "react";

/**
 * Jobs finished per minute, last 10 minutes: a stacked column per minute, succeeded (status green) at the
 * baseline, failed + dead (status red) on top. Thin columns with a 2px surface gap between segments and a rounded
 * data end; one recessive baseline; legend above; hover tooltip per minute; a table view for exact numbers.
 */
const GOOD = "#0aac23";
const CRITICAL = "#dc3c3d";
const HEIGHT = 96;
const WIDTH = 300;
const GAP = 2;
const RADIUS = 4;

export interface ThroughputPoint {
  minute: string;
  succeeded: number;
  failed: number;
}

/** A column segment whose top corners are rounded (the data end); the bottom sits square on what is below. */
function topRounded(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.min(r, h, w / 2);
  return `M${x},${y + h} V${y + rr} Q${x},${y} ${x + rr},${y} H${x + w - rr} Q${x + w},${y} ${x + w},${y + rr} V${y + h} Z`;
}

const minuteLabel = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function ThroughputChart({
  points,
  mounted,
}: {
  points: ThroughputPoint[];
  mounted: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(4, ...points.map((p) => p.succeeded + p.failed));
  const slot = WIDTH / points.length;
  const barWidth = Math.min(18, slot * 0.6);
  const scale = (n: number) => (n / max) * (HEIGHT - 4);
  const total = points.reduce((n, p) => n + p.succeeded + p.failed, 0);
  const hovered = hover === null ? null : points[hover];

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-4 text-xs text-slate-600">
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="inline-block h-2.5 w-2.5 rounded-sm"
            style={{ background: GOOD }}
          />
          Succeeded
        </span>
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="inline-block h-2.5 w-2.5 rounded-sm"
            style={{ background: CRITICAL }}
          />
          Failed / dead
        </span>
        <span className="ml-auto tabular-nums" data-testid="throughput-total">
          {total.toLocaleString("en-US")} in 10 min · peak {max === 4 && total === 0 ? 0 : max}/min
        </span>
      </div>
      <div className="relative">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="none"
          className="block h-24 w-full"
          role="img"
          aria-label={`Jobs finished per minute over the last 10 minutes: ${total} in total`}
          onMouseLeave={() => setHover(null)}
        >
          {points.map((p, i) => {
            const x = i * slot + (slot - barWidth) / 2;
            const okH = scale(p.succeeded);
            const badH = scale(p.failed);
            const okY = HEIGHT - okH;
            const badY = okY - (okH > 0 && badH > 0 ? GAP : 0) - badH;
            return (
              <g key={p.minute}>
                {okH > 0 ? (
                  <path
                    d={
                      badH > 0
                        ? `M${x},${HEIGHT} V${okY} H${x + barWidth} V${HEIGHT} Z`
                        : topRounded(x, okY, barWidth, okH, RADIUS)
                    }
                    fill={GOOD}
                  />
                ) : null}
                {badH > 0 ? (
                  <path d={topRounded(x, badY, barWidth, badH, RADIUS)} fill={CRITICAL} />
                ) : null}
                {/* Hit target: the whole slot, taller than the mark. */}
                <rect
                  x={i * slot}
                  y={0}
                  width={slot}
                  height={HEIGHT}
                  fill={hover === i ? "rgba(15,23,42,0.05)" : "transparent"}
                  onMouseEnter={() => setHover(i)}
                />
              </g>
            );
          })}
          <line
            x1={0}
            x2={WIDTH}
            y1={HEIGHT - 0.5}
            y2={HEIGHT - 0.5}
            stroke="#c2c2c2"
            strokeWidth={1}
          />
        </svg>
        {hovered && mounted ? (
          <div
            role="tooltip"
            className="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md border border-slate-200 bg-white px-2 py-1 text-xs shadow-sm"
            style={{ left: `${((hover! + 0.5) / points.length) * 100}%` }}
          >
            <div className="font-medium text-slate-800">{minuteLabel(hovered.minute)}</div>
            <div className="tabular-nums text-slate-600">
              {hovered.succeeded} succeeded · {hovered.failed} failed
            </div>
          </div>
        ) : null}
      </div>
      <div className="flex justify-between text-[11px] text-slate-500">
        <span>10 min ago</span>
        <span>now</span>
      </div>
      <details className="text-xs text-slate-600">
        <summary className="cursor-pointer select-none text-slate-500">Table</summary>
        <table className="mt-1 w-full tabular-nums">
          <thead>
            <tr className="text-left text-slate-500">
              <th className="font-normal">Minute</th>
              <th className="text-right font-normal">Succeeded</th>
              <th className="text-right font-normal">Failed</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.minute}>
                <td>{mounted ? minuteLabel(p.minute) : ""}</td>
                <td className="text-right">{p.succeeded}</td>
                <td className="text-right">{p.failed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
