import { anchorsToSvgD, getPathBounds } from "./path-ops.ts";
import {
  createEllipsePath,
  createLinePath,
  createRectPath,
} from "./primitives.ts";
import {
  createVectorId,
  type VectorAnchor,
  type VectorPaint,
  type VectorPathShape,
  type VectorScene,
  type VectorStroke,
} from "./types.ts";

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function unescapeXml(str: string): string {
  return str
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

function fmt(n: number): string {
  const r = Math.round(n * 10000) / 10000;
  if (Object.is(r, -0) || Math.abs(r) < 1e-9) return "0";
  return String(r);
}

function linearGradientCoords(angleDeg: number): {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
} {
  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(rad) * 0.5;
  const dy = Math.sin(rad) * 0.5;
  return {
    x1: (0.5 - dx) * 100,
    y1: (0.5 - dy) * 100,
    x2: (0.5 + dx) * 100,
    y2: (0.5 + dy) * 100,
  };
}

/**
 * Export a `VectorScene` into a standalone, lossless SVG document string.
 */
export function exportVectorSceneToSvg(scene: VectorScene): string {
  const visibleShapes = scene.shapes.filter((s) => s.visible);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const shape of visibleShapes) {
    if (shape.type === "path") {
      if (shape.anchors.length === 0) continue;
      const b = getPathBounds(shape.anchors, shape.closed);
      const pad = (shape.stroke.width || 0) / 2;
      minX = Math.min(minX, b.x - pad);
      minY = Math.min(minY, b.y - pad);
      maxX = Math.max(maxX, b.x + b.w + pad);
      maxY = Math.max(maxY, b.y + b.h + pad);
    } else {
      minX = Math.min(minX, shape.x);
      minY = Math.min(minY, shape.y);
      maxX = Math.max(maxX, shape.x + shape.w);
      maxY = Math.max(maxY, shape.y + shape.h);
    }
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 800;
    maxY = 600;
  }

  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);

  const defs: string[] = [];
  const body: string[] = [];
  const arrowMarkers = new Map<string, string>();

  const ensureArrowMarker = (color: string, isStart: boolean): string => {
    const key = `${isStart ? "start" : "end"}:${color}`;
    const existing = arrowMarkers.get(key);
    if (existing) return existing;

    const id = `arrow-${isStart ? "start" : "end"}-${arrowMarkers.size + 1}`;
    arrowMarkers.set(key, id);
    const orient = isStart ? "auto-start-reverse" : "auto";
    defs.push(
      `    <marker id="${id}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="${orient}">` +
        `<path d="M 0 1 L 10 5 L 0 9 z" fill="${escapeXml(color)}" /></marker>`,
    );
    return id;
  };

  let gradIdx = 0;

  for (const shape of visibleShapes) {
    if (shape.type === "path") {
      const d = anchorsToSvgD(shape.anchors, shape.closed);
      if (!d) continue;

      let fillAttr = 'fill="none"';
      if (shape.fill.type === "solid") {
        fillAttr = `fill="${escapeXml(shape.fill.color)}" fill-opacity="${fmt(shape.fill.alpha)}"`;
      } else if (shape.fill.type === "linear") {
        gradIdx += 1;
        const gradId = `grad-${gradIdx}`;
        const coords = linearGradientCoords(shape.fill.angle);
        const stopsXml = shape.fill.stops
          .map(
            (st) =>
              `<stop offset="${fmt(st.offset * 100)}%" stop-color="${escapeXml(st.color)}" stop-opacity="${fmt(st.alpha)}" />`,
          )
          .join("");
        defs.push(
          `    <linearGradient id="${gradId}" x1="${fmt(coords.x1)}%" y1="${fmt(coords.y1)}%" x2="${fmt(coords.x2)}%" y2="${fmt(coords.y2)}%" data-angle="${fmt(shape.fill.angle)}">${stopsXml}</linearGradient>`,
        );
        fillAttr = `fill="url(#${gradId})"`;
      }

      const attrs: string[] = [
        `id="${escapeXml(shape.id)}"`,
        `data-name="${escapeXml(shape.name)}"`,
        `d="${d}"`,
        fillAttr,
      ];

      if (shape.stroke.width > 0 && shape.stroke.alpha > 0) {
        attrs.push(`stroke="${escapeXml(shape.stroke.color)}"`);
        attrs.push(`stroke-width="${fmt(shape.stroke.width)}"`);
        attrs.push(`stroke-opacity="${fmt(shape.stroke.alpha)}"`);
        if (shape.stroke.dash && shape.stroke.dash.length > 0) {
          attrs.push(
            `stroke-dasharray="${shape.stroke.dash.map(fmt).join(" ")}"`,
          );
        }
        if (shape.stroke.lineCap) {
          attrs.push(`stroke-linecap="${shape.stroke.lineCap}"`);
        }
        if (shape.stroke.lineJoin) {
          attrs.push(`stroke-linejoin="${shape.stroke.lineJoin}"`);
        }
        if (shape.stroke.startArrow) {
          const mid = ensureArrowMarker(shape.stroke.color, true);
          attrs.push(`marker-start="url(#${mid})"`);
        }
        if (shape.stroke.endArrow) {
          const mid = ensureArrowMarker(shape.stroke.color, false);
          attrs.push(`marker-end="url(#${mid})"`);
        }
      } else {
        attrs.push('stroke="none"');
      }

      if (shape.opacity < 1) {
        attrs.push(`opacity="${fmt(shape.opacity)}"`);
      }

      body.push(`  <path ${attrs.join(" ")} />`);

      if (shape.text) {
        const b = getPathBounds(shape.anchors, shape.closed);
        const cx = b.x + b.w / 2;
        const cy = b.y + b.h / 2;
        const fontSize = shape.fontSize ?? 14;
        const textColor = shape.textColor ?? "#111111";
        body.push(
          `  <text x="${fmt(cx)}" y="${fmt(cy)}" font-size="${fmt(fontSize)}" fill="${escapeXml(textColor)}" text-anchor="middle" dominant-baseline="central">${escapeXml(shape.text)}</text>`,
        );
      }
    } else {
      const anchor =
        shape.align === "center"
          ? "middle"
          : shape.align === "right"
            ? "end"
            : "start";
      const tx =
        shape.align === "center"
          ? shape.x + shape.w / 2
          : shape.align === "right"
            ? shape.x + shape.w
            : shape.x;
      const ty = shape.y + shape.fontSize;

      const attrs: string[] = [
        `id="${escapeXml(shape.id)}"`,
        `data-name="${escapeXml(shape.name)}"`,
        `x="${fmt(tx)}"`,
        `y="${fmt(ty)}"`,
        `font-size="${fmt(shape.fontSize)}"`,
        `fill="${escapeXml(shape.color)}"`,
        `text-anchor="${anchor}"`,
      ];
      if (shape.fontWeight !== undefined) {
        attrs.push(`font-weight="${shape.fontWeight}"`);
      }
      if (shape.opacity < 1) {
        attrs.push(`opacity="${fmt(shape.opacity)}"`);
      }
      body.push(`  <text ${attrs.join(" ")}>${escapeXml(shape.text)}</text>`);
    }
  }

  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${fmt(minX)} ${fmt(minY)} ${fmt(width)} ${fmt(height)}" width="${fmt(width)}" height="${fmt(height)}">`,
  ];
  if (defs.length > 0) {
    lines.push("  <defs>");
    lines.push(...defs);
    lines.push("  </defs>");
  }
  lines.push(...body);
  lines.push("</svg>");
  return lines.join("\n");
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const key = m[1]!;
    const val = unescapeXml(m[2] ?? m[3] ?? "");
    attrs[key] = val;
  }

  // Merge inline style="..." declarations (lower precedence than explicit attrs or override? In SVG style overrides attrs)
  if (attrs.style) {
    for (const decl of attrs.style.split(";")) {
      const colon = decl.indexOf(":");
      if (colon === -1) continue;
      const k = decl.slice(0, colon).trim();
      const v = decl.slice(colon + 1).trim();
      if (k && v) attrs[k] = v;
    }
  }

  return attrs;
}

function parseNumber(val: string | undefined, fallback = 0): number {
  if (val === undefined) return fallback;
  const n = parseFloat(val);
  return Number.isFinite(n) ? n : fallback;
}

function parsePercentOrRatio(val: string | undefined, fallback: number): number {
  if (val === undefined) return fallback;
  const trimmed = val.trim();
  if (trimmed.endsWith("%")) {
    const n = parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(n) ? n / 100 : fallback;
  }
  const n = parseFloat(trimmed);
  return Number.isFinite(n) ? n : fallback;
}

function parseLinearGradients(
  svgText: string,
): Map<string, Extract<VectorPaint, { type: "linear" }>> {
  const map = new Map<string, Extract<VectorPaint, { type: "linear" }>>();
  const gradRe = /<linearGradient\b([^>]*)>([\s\S]*?)<\/linearGradient>/gi;
  let m: RegExpExecArray | null;
  while ((m = gradRe.exec(svgText)) !== null) {
    const attrs = parseAttributes(m[1] ?? "");
    const id = attrs.id;
    if (!id) continue;

    let angle = 0;
    if (attrs["data-angle"] !== undefined) {
      angle = parseNumber(attrs["data-angle"], 0);
    } else {
      const x1 = parsePercentOrRatio(attrs.x1, 0);
      const y1 = parsePercentOrRatio(attrs.y1, 0);
      const x2 = parsePercentOrRatio(attrs.x2, 1);
      const y2 = parsePercentOrRatio(attrs.y2, 0);
      angle = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
    }

    const stops: Array<{ offset: number; color: string; alpha: number }> = [];
    const stopRe = /<stop\b([^>]*)\/?>/gi;
    let sm: RegExpExecArray | null;
    while ((sm = stopRe.exec(m[2] ?? "")) !== null) {
      const sAttrs = parseAttributes(sm[1] ?? "");
      stops.push({
        offset: parsePercentOrRatio(sAttrs.offset, 0),
        color: sAttrs["stop-color"] ?? "#000000",
        alpha: parseNumber(sAttrs["stop-opacity"], 1),
      });
    }

    if (stops.length > 0) {
      map.set(id, { type: "linear", angle, stops });
    }
  }
  return map;
}

function extractStyle(
  attrs: Record<string, string>,
  gradients: Map<string, Extract<VectorPaint, { type: "linear" }>>,
  defaultFill: VectorPaint,
): { fill: VectorPaint; stroke: VectorStroke; opacity: number } {
  let fill: VectorPaint = defaultFill;
  const fillVal = attrs.fill?.trim();
  if (fillVal !== undefined) {
    if (fillVal === "none" || fillVal === "transparent") {
      fill = { type: "none" };
    } else {
      const urlMatch = /^url\(#([^)]+)\)$/.exec(fillVal);
      if (urlMatch && gradients.has(urlMatch[1]!)) {
        fill = gradients.get(urlMatch[1]!)!;
      } else {
        fill = {
          type: "solid",
          color: fillVal,
          alpha: parseNumber(attrs["fill-opacity"], 1),
        };
      }
    }
  }

  const strokeVal = attrs.stroke?.trim();
  const hasStroke =
    strokeVal !== undefined &&
    strokeVal !== "none" &&
    strokeVal !== "transparent";
  const stroke: VectorStroke = {
    color: hasStroke ? strokeVal! : "#000000",
    width: hasStroke ? parseNumber(attrs["stroke-width"], 1) : 0,
    alpha: hasStroke ? parseNumber(attrs["stroke-opacity"], 1) : 0,
  };

  if (attrs["stroke-dasharray"] && attrs["stroke-dasharray"] !== "none") {
    const dash = attrs["stroke-dasharray"]
      .split(/[\s,]+/)
      .map((s) => parseFloat(s))
      .filter((n) => Number.isFinite(n) && n >= 0);
    if (dash.length > 0) stroke.dash = dash;
  }

  const lineCap = attrs["stroke-linecap"];
  if (lineCap === "round" || lineCap === "butt" || lineCap === "square") {
    stroke.lineCap = lineCap;
  }

  const lineJoin = attrs["stroke-linejoin"];
  if (lineJoin === "round" || lineJoin === "miter" || lineJoin === "bevel") {
    stroke.lineJoin = lineJoin;
  }

  if (attrs["marker-start"] && attrs["marker-start"] !== "none") {
    stroke.startArrow = true;
  }
  if (attrs["marker-end"] && attrs["marker-end"] !== "none") {
    stroke.endArrow = true;
  }

  const opacity = parseNumber(attrs.opacity, 1);
  return { fill, stroke, opacity };
}

function parsePointsList(raw: string): Array<{ x: number; y: number }> {
  const nums = raw.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi);
  if (!nums) return [];
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    pts.push({ x: parseFloat(nums[i]!), y: parseFloat(nums[i + 1]!) });
  }
  return pts;
}

interface ParsedSubpath {
  anchors: VectorAnchor[];
  closed: boolean;
}

/**
 * Parse an SVG `d` attribute supporting M/m, L/l, H/h, V/v, C/c, S/s, Q/q, T/t, Z/z.
 */
function parseSvgPathD(d: string): ParsedSubpath[] {
  const tokens =
    d.match(/[a-zA-Z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/g) ?? [];
  const subpaths: ParsedSubpath[] = [];

  let currAnchors: VectorAnchor[] = [];
  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;
  let lastCmd = "";
  let lastCtrlX = 0;
  let lastCtrlY = 0;
  let idx = 0;

  const isCommand = (tok: string) => /^[a-zA-Z]$/.test(tok);
  const nextNum = (): number => {
    const val = parseFloat(tokens[idx] ?? "0");
    idx += 1;
    return Number.isFinite(val) ? val : 0;
  };
  const hasMoreNums = (): boolean =>
    idx < tokens.length && !isCommand(tokens[idx]!);

  const flushSubpath = (closed: boolean) => {
    if (currAnchors.length === 0) return;

    if (closed && currAnchors.length >= 2) {
      const first = currAnchors[0]!;
      const last = currAnchors[currAnchors.length - 1]!;
      if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-4) {
        if (last.inX !== undefined && last.inY !== undefined) {
          first.inX = last.inX;
          first.inY = last.inY;
          if (first.outX !== undefined && first.outY !== undefined) {
            const dx1 = first.x - first.inX;
            const dy1 = first.y - first.inY;
            const dx2 = first.outX - first.x;
            const dy2 = first.outY - first.y;
            first.mode =
              Math.abs(dx1 - dx2) < 1e-3 && Math.abs(dy1 - dy2) < 1e-3
                ? "mirrored"
                : "disconnected";
          } else {
            first.mode = "disconnected";
          }
        }
        currAnchors.pop();
      }
    }

    if (currAnchors.length > 0) {
      subpaths.push({ anchors: currAnchors, closed });
    }
    currAnchors = [];
  };

  const appendCubic = (
    c1x: number,
    c1y: number,
    c2x: number,
    c2y: number,
    ex: number,
    ey: number,
  ) => {
    if (currAnchors.length === 0) {
      currAnchors.push({
        id: createVectorId("anc"),
        x: curX,
        y: curY,
        mode: "corner",
      });
    }
    const prev = currAnchors[currAnchors.length - 1]!;
    prev.outX = c1x;
    prev.outY = c1y;
    if (prev.inX !== undefined && prev.inY !== undefined) {
      const dx1 = prev.x - prev.inX;
      const dy1 = prev.y - prev.inY;
      const dx2 = prev.outX - prev.x;
      const dy2 = prev.outY - prev.y;
      prev.mode =
        Math.abs(dx1 - dx2) < 1e-3 && Math.abs(dy1 - dy2) < 1e-3
          ? "mirrored"
          : "disconnected";
    } else {
      prev.mode = "disconnected";
    }

    currAnchors.push({
      id: createVectorId("anc"),
      x: ex,
      y: ey,
      inX: c2x,
      inY: c2y,
      mode: "disconnected",
    });

    curX = ex;
    curY = ey;
  };

  let cmd = "";
  while (idx < tokens.length) {
    const tok = tokens[idx]!;
    if (isCommand(tok)) {
      cmd = tok;
      idx += 1;
    } else if (!cmd) {
      idx += 1;
      continue;
    }

    switch (cmd) {
      case "M":
      case "m": {
        flushSubpath(false);
        const rel = cmd === "m";
        const x = nextNum() + (rel ? curX : 0);
        const y = nextNum() + (rel ? curY : 0);
        curX = x;
        curY = y;
        startX = x;
        startY = y;
        currAnchors.push({
          id: createVectorId("anc"),
          x,
          y,
          mode: "corner",
        });
        lastCmd = cmd;
        // Subsequent coordinate pairs are treated as L / l
        cmd = rel ? "l" : "L";
        break;
      }

      case "L":
      case "l": {
        const rel = cmd === "l";
        do {
          const x = nextNum() + (rel ? curX : 0);
          const y = nextNum() + (rel ? curY : 0);
          curX = x;
          curY = y;
          currAnchors.push({
            id: createVectorId("anc"),
            x,
            y,
            mode: "corner",
          });
          lastCmd = cmd;
        } while (hasMoreNums());
        break;
      }

      case "H":
      case "h": {
        const rel = cmd === "h";
        do {
          const x = nextNum() + (rel ? curX : 0);
          curX = x;
          currAnchors.push({
            id: createVectorId("anc"),
            x: curX,
            y: curY,
            mode: "corner",
          });
          lastCmd = cmd;
        } while (hasMoreNums());
        break;
      }

      case "V":
      case "v": {
        const rel = cmd === "v";
        do {
          const y = nextNum() + (rel ? curY : 0);
          curY = y;
          currAnchors.push({
            id: createVectorId("anc"),
            x: curX,
            y: curY,
            mode: "corner",
          });
          lastCmd = cmd;
        } while (hasMoreNums());
        break;
      }

      case "C":
      case "c": {
        const rel = cmd === "c";
        do {
          const ox = rel ? curX : 0;
          const oy = rel ? curY : 0;
          const x1 = nextNum() + ox;
          const y1 = nextNum() + oy;
          const x2 = nextNum() + ox;
          const y2 = nextNum() + oy;
          const x = nextNum() + ox;
          const y = nextNum() + oy;
          appendCubic(x1, y1, x2, y2, x, y);
          lastCtrlX = x2;
          lastCtrlY = y2;
          lastCmd = cmd;
        } while (hasMoreNums());
        break;
      }

      case "S":
      case "s": {
        const rel = cmd === "s";
        do {
          const ox = rel ? curX : 0;
          const oy = rel ? curY : 0;
          const x1 =
            lastCmd === "C" || lastCmd === "c" || lastCmd === "S" || lastCmd === "s"
              ? 2 * curX - lastCtrlX
              : curX;
          const y1 =
            lastCmd === "C" || lastCmd === "c" || lastCmd === "S" || lastCmd === "s"
              ? 2 * curY - lastCtrlY
              : curY;
          const x2 = nextNum() + ox;
          const y2 = nextNum() + oy;
          const x = nextNum() + ox;
          const y = nextNum() + oy;
          appendCubic(x1, y1, x2, y2, x, y);
          lastCtrlX = x2;
          lastCtrlY = y2;
          lastCmd = cmd;
        } while (hasMoreNums());
        break;
      }

      case "Q":
      case "q": {
        const rel = cmd === "q";
        do {
          const ox = rel ? curX : 0;
          const oy = rel ? curY : 0;
          const qx = nextNum() + ox;
          const qy = nextNum() + oy;
          const x = nextNum() + ox;
          const y = nextNum() + oy;
          // Elevate quadratic (cur, q, end) to exact cubic
          const c1x = curX + (2 / 3) * (qx - curX);
          const c1y = curY + (2 / 3) * (qy - curY);
          const c2x = x + (2 / 3) * (qx - x);
          const c2y = y + (2 / 3) * (qy - y);
          appendCubic(c1x, c1y, c2x, c2y, x, y);
          lastCtrlX = qx;
          lastCtrlY = qy;
          lastCmd = cmd;
        } while (hasMoreNums());
        break;
      }

      case "T":
      case "t": {
        const rel = cmd === "t";
        do {
          const ox = rel ? curX : 0;
          const oy = rel ? curY : 0;
          const qx =
            lastCmd === "Q" || lastCmd === "q" || lastCmd === "T" || lastCmd === "t"
              ? 2 * curX - lastCtrlX
              : curX;
          const qy =
            lastCmd === "Q" || lastCmd === "q" || lastCmd === "T" || lastCmd === "t"
              ? 2 * curY - lastCtrlY
              : curY;
          const x = nextNum() + ox;
          const y = nextNum() + oy;
          const c1x = curX + (2 / 3) * (qx - curX);
          const c1y = curY + (2 / 3) * (qy - curY);
          const c2x = x + (2 / 3) * (qx - x);
          const c2y = y + (2 / 3) * (qy - y);
          appendCubic(c1x, c1y, c2x, c2y, x, y);
          lastCtrlX = qx;
          lastCtrlY = qy;
          lastCmd = cmd;
        } while (hasMoreNums());
        break;
      }

      case "Z":
      case "z": {
        curX = startX;
        curY = startY;
        flushSubpath(true);
        lastCmd = cmd;
        cmd = "";
        break;
      }

      default: {
        // Unsupported command (e.g., A/a): consume any trailing numbers safely
        while (hasMoreNums()) {
          idx += 1;
        }
        cmd = "";
        break;
      }
    }
  }

  flushSubpath(false);
  return subpaths;
}

/**
 * Parse an SVG string into editable `VectorPathShape[]`
 * (supports `<rect>`, `<circle>`, `<ellipse>`, `<line>`, `<polygon>`, `<polyline>`, and `<path>`).
 */
export function importSvgToVectorShapes(svgText: string): VectorPathShape[] {
  const gradients = parseLinearGradients(svgText);
  // Strip <defs>...</defs> so marker paths inside <defs> aren't imported as shapes
  const stripped = svgText.replace(/<defs\b[^>]*>[\s\S]*?<\/defs>/gi, "");

  const shapes: VectorPathShape[] = [];
  const elemRe =
    /<(rect|circle|ellipse|line|polygon|polyline|path)\b([^>]*?)\/?>/gi;
  let m: RegExpExecArray | null;
  let count = 0;

  while ((m = elemRe.exec(stripped)) !== null) {
    const tag = m[1]!.toLowerCase();
    const attrs = parseAttributes(m[2] ?? "");
    const baseName = attrs["data-name"] || attrs.id || `${tag} ${++count}`;
    const baseId = attrs.id || createVectorId("shape");

    const defaultFill: VectorPaint =
      tag === "line" || tag === "polyline"
        ? { type: "none" }
        : { type: "solid", color: "#000000", alpha: 1 };
    const { fill, stroke, opacity } = extractStyle(attrs, gradients, defaultFill);

    if (tag === "rect") {
      const x = parseNumber(attrs.x, 0);
      const y = parseNumber(attrs.y, 0);
      const w = parseNumber(attrs.width, 0);
      const h = parseNumber(attrs.height, 0);
      const rx = parseNumber(attrs.rx ?? attrs.ry, 0);
      if (w > 0 && h > 0) {
        shapes.push({
          id: baseId,
          type: "path",
          name: baseName,
          anchors: createRectPath(x, y, w, h, rx),
          closed: true,
          fill,
          stroke,
          opacity,
          visible: true,
          locked: false,
        });
      }
    } else if (tag === "circle") {
      const cx = parseNumber(attrs.cx, 0);
      const cy = parseNumber(attrs.cy, 0);
      const r = parseNumber(attrs.r, 0);
      if (r > 0) {
        shapes.push({
          id: baseId,
          type: "path",
          name: baseName,
          anchors: createEllipsePath(cx - r, cy - r, r * 2, r * 2),
          closed: true,
          fill,
          stroke,
          opacity,
          visible: true,
          locked: false,
        });
      }
    } else if (tag === "ellipse") {
      const cx = parseNumber(attrs.cx, 0);
      const cy = parseNumber(attrs.cy, 0);
      const rx = parseNumber(attrs.rx, 0);
      const ry = parseNumber(attrs.ry, 0);
      if (rx > 0 && ry > 0) {
        shapes.push({
          id: baseId,
          type: "path",
          name: baseName,
          anchors: createEllipsePath(cx - rx, cy - ry, rx * 2, ry * 2),
          closed: true,
          fill,
          stroke,
          opacity,
          visible: true,
          locked: false,
        });
      }
    } else if (tag === "line") {
      const x1 = parseNumber(attrs.x1, 0);
      const y1 = parseNumber(attrs.y1, 0);
      const x2 = parseNumber(attrs.x2, 0);
      const y2 = parseNumber(attrs.y2, 0);
      shapes.push({
        id: baseId,
        type: "path",
        name: baseName,
        anchors: createLinePath(x1, y1, x2, y2),
        closed: false,
        fill: { type: "none" },
        stroke,
        opacity,
        visible: true,
        locked: false,
      });
    } else if (tag === "polygon" || tag === "polyline") {
      const pts = parsePointsList(attrs.points ?? "");
      if (pts.length >= 2) {
        const anchors: VectorAnchor[] = pts.map((pt) => ({
          id: createVectorId("anc"),
          x: pt.x,
          y: pt.y,
          mode: "corner",
        }));
        shapes.push({
          id: baseId,
          type: "path",
          name: baseName,
          anchors,
          closed: tag === "polygon",
          fill,
          stroke,
          opacity,
          visible: true,
          locked: false,
        });
      }
    } else if (tag === "path") {
      const d = attrs.d ?? "";
      const subpaths = parseSvgPathD(d);
      subpaths.forEach((sp, i) => {
        if (sp.anchors.length === 0) return;
        shapes.push({
          id: i === 0 ? baseId : createVectorId("shape"),
          type: "path",
          name: subpaths.length > 1 ? `${baseName} (${i + 1})` : baseName,
          anchors: sp.anchors,
          closed: sp.closed,
          fill,
          stroke,
          opacity,
          visible: true,
          locked: false,
        });
      });
    }
  }

  return shapes;
}
