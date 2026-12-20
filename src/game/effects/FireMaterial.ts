import * as THREE from 'three'

export function fireMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    fog: true,
    uniforms: THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
    vertexShader: /* glsl */ `
      #include <fog_pars_vertex>
      attribute vec4 particle;
      varying vec4 data;
      varying vec2 p;
      void main() {
        data = particle;
        p = uv * 2. - 1.;
        vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(0.,0.,0.,1.);
        mvPosition.xy += position.xy * vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz));
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <fog_pars_fragment>
      varying vec4 data; // kind, seed, time, opacity
      varying vec2 p;
      float hash(vec2 v) {
        vec3 q = fract(v.xyx * vec3(.1031,.1030,.0973));
        q += dot(q, q.yzx + 33.33);
        return fract((q.x + q.y) * q.z);
      }
      float noise(vec2 v) {
        vec2 i = floor(v), f = fract(v);
        f = f*f*(3.-2.*f);
        return mix(mix(hash(i), hash(i+vec2(1,0)), f.x),
                   mix(hash(i+vec2(0,1)), hash(i+1.), f.x), f.y);
      }
      void main() {
        float alpha = data.w;
        #ifdef FOG_EXP2
          alpha *= exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
        #elif defined(USE_FOG)
          alpha *= 1. - smoothstep(fogNear, fogFar, vFogDepth);
        #endif
        if (alpha < .004) discard;
        vec3 color;
        if (data.x < .5) {
          float h = p.y * .5 + .5;
          vec2 flow = vec2(p.x * 2.5 + data.y, h * 4. - data.z * 4.);
          float curl = noise(flow * .63) - .5;
          float n = .65 * noise(flow + curl) + .35 * noise(flow * 2.4);
          float x = abs(p.x + curl * h * .92);
          float heat = 1. - h - x * .98 + (n-.5) * .92;
          float edge = smoothstep(-.16,.12,heat);
          alpha *= (edge * .86 + .14 * smoothstep(-.54,.05,heat))
                   * smoothstep(0.,.18,h - .15*x*x) * (1.-smoothstep(.76,1.,h))
                   * (1.-smoothstep(.69,1.,abs(p.x)));
          color = mix(vec3(1.,.024,.002), vec3(1.,.36,.008), smoothstep(.01,.47,heat));
          color = mix(color, vec3(1.,.94,.39), smoothstep(.42,.86,heat));
        } else {
          float r = length(p);
          if (r >= 1.) discard;
          vec2 q = p * 2. + vec2(data.y, -data.z * .55);
          float n = .65 * noise(q) + .35 * noise(q * 2.7);
          alpha *= (1.-smoothstep(.08,1.,r)) * smoothstep(.04,.69,n + .24 - r*.3);
          color = data.x < 1.5 ? mix(vec3(.025,.021,.02),vec3(.22,.20,.18),n*.8+p.y*.18)
                               : mix(vec3(1.,.06,.002),vec3(1.,.86,.24),1.-r);
        }
        gl_FragColor = vec4(color, alpha);
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  })
}
