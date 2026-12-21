// GPU motion for a splat world: a swirl-in "assemble" effect, a flowing waterfall and a
// light flutter at the bubble's edge. Everything runs as a Spark dyno objectModifier,
// so all splats move on the GPU each frame.
//
// The modifier works in the splat file's own (local) coordinates. Callers give positions in
// root space; toLocal() converts them using the inner group's matrix.
import * as THREE from "three";
import { dyno } from "@sparkjsdev/spark";

const GLSL_GLOBALS = `
float smHash(uint x) {
  x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16;
  return float(x) / 4294967295.0;
}
vec3 smRotate(vec3 p, vec3 axis, float a) {
  return p * cos(a) + cross(axis, p) * sin(a) + axis * dot(axis, p) * (1.0 - cos(a));
}
`;

export function createMotion() {
  const u = {
    time: dyno.dynoFloat(0),
    assemble: dyno.dynoFloat(1),   // 0 = scattered, 1 = fully formed
    center: dyno.dynoVec3(new THREE.Vector3()),
    up: dyno.dynoVec3(new THREE.Vector3(0, 1, 0)),
    radius: dyno.dynoFloat(1),
    wfTop: dyno.dynoVec3(new THREE.Vector3()),
    wfDir: dyno.dynoVec3(new THREE.Vector3(0, -1, 0)),   // unit vector, top -> bottom
    wfLen: dyno.dynoFloat(0),
    wfR: dyno.dynoFloat(0),
    wfSpeed: dyno.dynoFloat(0),
  };

  const modifier = dyno.dynoBlock({ gsplat: dyno.Gsplat }, { gsplat: dyno.Gsplat }, ({ gsplat }) => {
    const d = new dyno.Dyno({
      inTypes: {
        gsplat: dyno.Gsplat, time: "float", assemble: "float", center: "vec3", up: "vec3",
        radius: "float", wfTop: "vec3", wfDir: "vec3", wfLen: "float", wfR: "float", wfSpeed: "float",
      },
      outTypes: { gsplat: dyno.Gsplat },
      inputs: { gsplat, ...u },
      globals: () => [GLSL_GLOBALS],
      statements: ({ inputs: i, outputs: o }) => dyno.unindentLines(`
        ${o.gsplat} = ${i.gsplat};
        if (isGsplatActive(${o.gsplat}.flags)) {
          uint id = uint(${o.gsplat}.index);
          float h1 = smHash(id * 3u + 1u), h2 = smHash(id * 3u + 2u), h3 = smHash(id * 3u + 3u);
          vec3 c = ${o.gsplat}.center;
          vec3 up = ${i.up};
          vec3 down = -up;

          // --- waterfall: bright splats inside a (possibly slanted) column scroll down and wrap
          if (${i.wfLen} > 0.0) {
            vec3 fall = ${i.wfDir};
            vec3 v = c - ${i.wfTop};
            float a = dot(v, fall);
            vec3 perp = v - a * fall;
            vec3 rgb = ${o.gsplat}.rgba.rgb;
            if (length(perp) < ${i.wfR} && a > -0.05 * ${i.wfLen} && a < ${i.wfLen}
                && min(rgb.r, min(rgb.g, rgb.b)) > 0.55) {
              float a2 = mod(a + ${i.time} * ${i.wfSpeed} * (0.85 + 0.3 * h1), ${i.wfLen});
              // a little sideways spray that grows as the water falls
              vec3 side = normalize(perp + vec3(1e-4));
              perp += side * (a2 / ${i.wfLen}) * ${i.wfR} * 0.15 * sin(${i.time} * 3.0 + h2 * 6.283);
              c = ${i.wfTop} + perp + a2 * fall;
              // fade in at the lip and out at the bottom so the wrap is not visible
              float f = smoothstep(0.0, 0.06, a2 / ${i.wfLen}) * (1.0 - smoothstep(0.9, 1.0, a2 / ${i.wfLen}));
              ${o.gsplat}.rgba.a *= f;
              // the source splats are long vertical streaks, which hide any motion along
              // their length: cap their size and vary brightness so the water reads as falling
              ${o.gsplat}.scales = min(${o.gsplat}.scales, vec3(${i.wfLen} * 0.06));
              ${o.gsplat}.rgba.rgb *= mix(0.7, 1.3, h3);
            }
          }

          // --- edge flutter: splats near the bubble's rim drift like leaves
          vec3 fromC = c - ${i.center};
          float dist = length(fromC);
          float rim = smoothstep(0.75, 1.0, dist / ${i.radius});
          if (rim > 0.0) {
            vec3 wob = vec3(sin(${i.time} * 1.7 + h1 * 6.283), sin(${i.time} * 1.3 + h2 * 6.283),
                            sin(${i.time} * 1.1 + h3 * 6.283));
            c += wob * rim * ${i.radius} * 0.025;
          }

          // --- assemble: each splat swirls in from the centre after its own delay
          if (${i.assemble} < 1.0 && dist > ${i.radius} * 1.05) {
            // far backdrop (e.g. the sunset): no swirl, just fade in at the end
            ${o.gsplat}.rgba.a *= smoothstep(0.65, 1.0, ${i.assemble});
          } else if (${i.assemble} < 1.0) {
            float delay = 0.45 * h1 + 0.35 * clamp(dist / ${i.radius}, 0.0, 1.0);
            float t = clamp((${i.assemble} - delay) / 0.2, 0.0, 1.0);
            float e = t * t * (3.0 - 2.0 * t);
            vec3 rel = c - ${i.center};
            float ang = (1.0 - e) * (4.0 + 4.0 * h2);
            vec3 swirl = smRotate(rel, up, ang) * mix(0.05, 1.0, e);
            vec3 scatter = (vec3(h1, h2, h3) - 0.5) * ${i.radius} * 0.5 * (1.0 - e);
            c = ${i.center} + swirl + scatter + up * ${i.radius} * 0.25 * (1.0 - e) * sin(h3 * 6.283);
            ${o.gsplat}.scales *= mix(0.35, 1.0, e);
            ${o.gsplat}.rgba.a *= smoothstep(0.0, 0.25, t);
          }
          ${o.gsplat}.center = c;
        }
      `),
    });
    return { gsplat: d.outputs.gsplat };
  });

  return { u, modifier };
}

// Waterfall column from two root-space points (top of the fall and where it hits the pool).
export function waterfallUniforms(u, toLocal, k, { top, bottom, r, speed }) {
  const t = new THREE.Vector3(...top).applyMatrix4(toLocal);
  const b = new THREE.Vector3(...bottom).applyMatrix4(toLocal);
  u.wfTop.value.copy(t);
  u.wfDir.value.copy(b).sub(t).normalize();
  u.wfLen.value = t.distanceTo(b);
  u.wfR.value = r * k;
  u.wfSpeed.value = speed * k;
}
