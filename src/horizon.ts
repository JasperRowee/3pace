/**
 * The opening horizon: a planet far larger than the screen sits below it, so only its lit upper rim shows —
 * a thin bright edge, a soft atmosphere above it, everything else black. On load the rim rises into place;
 * the pointer nudges it a little so it reads as an object in space. One fragment shader, no libraries.
 */

const VERT = `
attribute vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }
`;

const FRAG = `
precision highp float;
uniform vec2 uRes;      // canvas size in pixels
uniform float uTime;    // seconds since start
uniform float uRise;    // 0 → 1 entrance progress
uniform vec2 uTilt;     // pointer offset, -1..1
uniform float uDpr;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

void main() {
  vec2 frag = gl_FragCoord.xy;           // origin bottom-left
  float w = uRes.x, h = uRes.y;
  float R = max(w, h) * 2.4;              // planet radius, much larger than the screen
  // How much of the planet shows above the bottom edge: rises from below on entrance.
  float visible = mix(-0.04, 0.2, uRise) * h;
  vec2 c = vec2(w * 0.5 + uTilt.x * 22.0 * uDpr, visible - R + uTilt.y * 10.0 * uDpr);
  vec2 d = frag - c;
  float dist = length(d);
  float edge = dist - R;                  // < 0 inside the planet, > 0 in space
  vec2 n = d / dist;                      // outward normal at this point
  float up = clamp(n.y, 0.0, 1.0);        // 1 at the top of the planet, where the light falls

  // Light comes from behind and above: strongest at the top of the limb, fading toward the sides.
  float sideFade = pow(up, 18.0);

  // The bright limb: a hairline right on the edge.
  float px = uDpr;
  float limb = exp(-abs(edge) / (1.1 * px)) * sideFade;

  // Atmosphere: a soft glow that falls off into space, a little wider than the limb.
  float atmo = edge > 0.0 ? exp(-edge / (46.0 * px)) * sideFade : 0.0;
  float haze = edge > 0.0 ? exp(-edge / (180.0 * px)) * pow(up, 10.0) : 0.0;

  // Night side: just under the edge a faint scattered light, then black.
  float inner = edge < 0.0 ? exp(edge / (26.0 * px)) * sideFade * 0.35 : 0.0;

  vec3 limbCol = vec3(0.96, 0.97, 1.0);
  vec3 atmoCol = vec3(0.55, 0.64, 0.86);
  vec3 col = limbCol * limb * 1.15 + atmoCol * (atmo * 0.55 + haze * 0.16) + vec3(0.36, 0.42, 0.58) * inner;

  // A few faint stars in the sky above the planet, twinkling slowly.
  if (edge > 0.0) {
    vec2 cell = floor(frag / (3.0 * px));
    float s = hash(cell);
    if (s > 0.99935) {
      float tw = 0.55 + 0.45 * sin(uTime * (0.6 + fract(s * 91.0)) + s * 40.0);
      float fadeNearRim = smoothstep(40.0 * px, 260.0 * px, edge);
      col += vec3(0.85) * tw * fadeNearRim * 0.7;
    }
  }

  col *= smoothstep(0.0, 0.35, uRise + 0.05);
  // Film grain, so the black never bands.
  col += (hash(frag + uTime) - 0.5) * 0.018;
  gl_FragColor = vec4(col, 1.0);
}
`;

export function mountHorizon(host: HTMLElement): void {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl", { antialias: false, alpha: false, premultipliedAlpha: false });
  if (!gl) {
    const fb = document.createElement("div");
    fb.className = "horizon-fallback";
    host.prepend(fb);
    return;
  }
  canvas.setAttribute("aria-hidden", "true");
  host.prepend(canvas);

  const compile = (type: number, src: string) => {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    return sh;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    canvas.remove();
    const fb = document.createElement("div");
    fb.className = "horizon-fallback";
    host.prepend(fb);
    return;
  }
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const uRes = gl.getUniformLocation(prog, "uRes");
  const uTime = gl.getUniformLocation(prog, "uTime");
  const uRise = gl.getUniformLocation(prog, "uRise");
  const uTilt = gl.getUniformLocation(prog, "uTilt");
  const uDpr = gl.getUniformLocation(prog, "uDpr");

  let dpr = 1;
  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = host.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(r.width * dpr));
    canvas.height = Math.max(1, Math.round(r.height * dpr));
    gl.viewport(0, 0, canvas.width, canvas.height);
  };
  resize();
  window.addEventListener("resize", () => {
    resize();
    if (reduce || !visible) requestAnimationFrame(frame);
  });

  const target = { x: 0, y: 0 };
  const tilt = { x: 0, y: 0 };
  window.addEventListener("pointermove", (e) => {
    target.x = (e.clientX / window.innerWidth) * 2 - 1;
    target.y = -((e.clientY / window.innerHeight) * 2 - 1);
  });

  const start = performance.now();
  const RISE_MS = 2200;
  const easeOut = (t: number) => 1 - Math.pow(1 - t, 4);
  let visible = true;
  new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? true;
    if (visible) requestAnimationFrame(frame);
  }).observe(host);

  function frame(now: number) {
    const t = (now - start) / 1000;
    const rise = reduce ? 1 : easeOut(Math.min(1, (now - start) / RISE_MS));
    tilt.x += (target.x - tilt.x) * 0.04;
    tilt.y += (target.y - tilt.y) * 0.04;
    gl!.uniform2f(uRes, canvas.width, canvas.height);
    gl!.uniform1f(uTime, t);
    gl!.uniform1f(uRise, rise);
    gl!.uniform2f(uTilt, reduce ? 0 : tilt.x, reduce ? 0 : tilt.y);
    gl!.uniform1f(uDpr, dpr);
    gl!.drawArrays(gl!.TRIANGLES, 0, 3);
    if (visible && !reduce) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
