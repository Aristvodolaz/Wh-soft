import type { CSSProperties } from "react";

// Pallets: the two dock pallets sit at receiving and shipping, the rest are stored stock.
const PALLETS = [
  { x: 52, y: 268, w: 52, h: 30 },
  { x: 210, y: 106, w: 30, h: 16 },
  { x: 470, y: 258, w: 30, h: 16 },
  { x: 516, y: 292, w: 30, h: 16 },
  { x: 656, y: 268, w: 52, h: 30 },
];

// Pick route: receiving, up the left corridor, through the storage gap, down to the aisle, on to shipping.
const PICK_ROUTE = "M96 196 H186 V50 H390 V196 H720";
// Same route relative to the carrier's start point (96,196), used by animateMotion.
const CARRIER_PATH = "M0 0 H90 V-146 H294 V0 H624";

// One aisle: docks on the sides, racks above and below, pick path through the gap.
// Motion: the carrier moves via SMIL below; the rest lives in globals.css (.plan-*, .cell-glow).
export function Aisle() {
  return (
    <svg className="aisle-svg" viewBox="0 0 780 400" role="img" aria-labelledby="aisle-title aisle-desc">
      <title id="aisle-title">Проход склада</title>
      <desc id="aisle-desc">
        Слева приёмка, в центре стеллажи хранения и проход отбора, справа отгрузка.
      </desc>

      <rect className="plan-paper" x="8" y="8" width="764" height="384" />
      <path
        className="plan-line"
        d="M28 28 H168 M28 28 V372 H168 M168 28 V168 M168 244 V372 M168 28 H612 M168 372 H612 M612 28 V168 M612 244 V372 M612 28 H752 V372 H612"
      />

      <g className="plan-line">
        <path d="M204 72 H328 V156 H204 Z M204 100 H328 M204 128 H328" />
        <path d="M452 72 H576 V156 H452 Z M452 100 H576 M452 128 H576" />
        <path d="M204 248 H328 V348 H204 Z M204 282 H328 M204 316 H328" />
        <path d="M452 248 H576 V348 H452 Z M452 282 H576 M452 316 H576" />
      </g>

      <rect className="cell-glow" x="204" y="100" width="124" height="28" />

      <path className="plan-route" pathLength={1} d={PICK_ROUTE} />
      <path className="plan-flow" d={PICK_ROUTE} />
      {/* Bright comet that trails the carrier along the route (dash driven by CSS, see globals.css) */}
      <path className="plan-trail" pathLength={1} d={PICK_ROUTE} />
      <rect className="plan-carrier" x="84" y="186" width="24" height="20" rx="3" opacity="0">
        {/* Same path as the drawn route, relative to the carrier's start (its centre is 96,196). Loop matches .cell-glow in globals.css. */}
        <animateMotion dur="7s" begin="2.6s" repeatCount="indefinite" path={CARRIER_PATH} />
        <animate
          attributeName="opacity"
          values="0;1;1;0"
          keyTimes="0;0.06;0.94;1"
          dur="7s"
          begin="2.6s"
          repeatCount="indefinite"
        />
      </rect>

      <g>
        {PALLETS.map((p, i) => (
          <rect
            key={`${p.x}-${p.y}`}
            className="plan-pallet"
            x={p.x}
            y={p.y}
            width={p.w}
            height={p.h}
            style={{ "--n": i } as CSSProperties}
          />
        ))}
      </g>

      <text className="zone-name" x="98" y="118" textAnchor="middle">
        Приёмка
      </text>
      <text className="zone-name" x="390" y="58" textAnchor="middle">
        Хранение
      </text>
      <text className="zone-name" x="390" y="228" textAnchor="middle">
        Отбор
      </text>
      <text className="zone-name" x="682" y="118" textAnchor="middle">
        Отгрузка
      </text>
      <text className="cell-code" x="266" y="116" textAnchor="middle">
        A-14
      </text>
      <text className="pick-label" x="266" y="18" textAnchor="middle">
        PL-2040 · 48
      </text>
    </svg>
  );
}
